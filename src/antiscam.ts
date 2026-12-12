// deterministic scam-image detector: perceptual hashing + OCR heuristics, no LLM judgment call
import { createHash } from 'node:crypto'

import { Jimp } from './jimp.js'
import { isAnimatedWebp } from './webp-frames.js'
import { inspectImage } from './image-inspect.js'
import { asBuffer, imageJob, JobQueue } from './image-jobs.js'
import { createWorker, PSM, type Worker } from 'tesseract.js'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { AsyncCache, withSuppressedNoise } from './util.js'

// bundled via npm instead of tesseract.js's default CDN fetch, so OCR works
// on hosts with restricted outbound network access
const ENG_LANG_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.resolve('@tesseract.js-data/eng/package.json'))),
  '4.0.0_best_int',
)

function bitsToHex(bits: string): string {
  let hex = ''
  for (let i = 0; i < bits.length; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16)
  }
  return hex
}

// bit count of every hex digit, and 0 for any character that is not one (what parseInt
// followed by a bitwise operator already did)
const HEX_VALUE = new Uint8Array(128)
for (let c = 0; c < 128; c++) {
  const v = parseInt(String.fromCharCode(c), 16)
  HEX_VALUE[c] = Number.isNaN(v) ? 0 : v
}
const NIBBLE_BITS = Uint8Array.from({ length: 16 }, (_, v) => (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1))

export function hammingDistance(hexA: string, hexB: string): number {
  if (hexA.length !== hexB.length) return 64
  let dist = 0
  for (let i = 0; i < hexA.length; i++) {
    const a = hexA.charCodeAt(i)
    const b = hexB.charCodeAt(i)
    dist += NIBBLE_BITS[(a < 128 ? HEX_VALUE[a] : 0) ^ (b < 128 ? HEX_VALUE[b] : 0)]
  }
  return dist
}

// dHash: resilient to re-encoding, resizing, mild recolouring
const DHASH_WIDTH = 9
const DHASH_HEIGHT = 8

export async function computeDHash(image: Awaited<ReturnType<typeof Jimp.read>>): Promise<string> {
  const img = image.clone().resize({ w: DHASH_WIDTH, h: DHASH_HEIGHT }).greyscale()
  let bits = ''
  for (let y = 0; y < DHASH_HEIGHT; y++) {
    for (let x = 0; x < DHASH_WIDTH - 1; x++) {
      const leftLum = (img.getPixelColor(x, y) >>> 24) & 0xff
      const rightLum = (img.getPixelColor(x + 1, y) >>> 24) & 0xff
      bits += leftLum > rightLum ? '1' : '0'
    }
  }
  return bitsToHex(bits)
}

// aHash: cheap, weak alone, good corroborating signal
const AHASH_SIZE = 8

export async function computeAHash(image: Awaited<ReturnType<typeof Jimp.read>>): Promise<string> {
  const img = image.clone().resize({ w: AHASH_SIZE, h: AHASH_SIZE }).greyscale()
  const lums: number[] = []
  for (let y = 0; y < AHASH_SIZE; y++) {
    for (let x = 0; x < AHASH_SIZE; x++) {
      lums.push((img.getPixelColor(x, y) >>> 24) & 0xff)
    }
  }
  const mean = lums.reduce((a, b) => a + b, 0) / lums.length
  return bitsToHex(lums.map((l) => (l > mean ? '1' : '0')).join(''))
}

// pHash: DCT-based, best of the three against recompression/watermarks, still loses
// against aggressive cropping (tested) - that case falls to the OCR heuristic instead
const PHASH_SAMPLE = 32
const PHASH_KEEP = 8

function dct1d(vec: number[]): number[] {
  const n = vec.length
  const out = new Array(n).fill(0)
  for (let k = 0; k < n; k++) {
    let sum = 0
    for (let i = 0; i < n; i++) {
      sum += vec[i] * Math.cos((Math.PI / n) * (i + 0.5) * k)
    }
    out[k] = sum * (k === 0 ? Math.sqrt(1 / n) : Math.sqrt(2 / n))
  }
  return out
}

export async function computePHash(image: Awaited<ReturnType<typeof Jimp.read>>): Promise<string> {
  const img = image.clone().resize({ w: PHASH_SAMPLE, h: PHASH_SAMPLE }).greyscale()

  const pixels: number[][] = []
  for (let y = 0; y < PHASH_SAMPLE; y++) {
    const row: number[] = []
    for (let x = 0; x < PHASH_SAMPLE; x++) row.push((img.getPixelColor(x, y) >>> 24) & 0xff)
    pixels.push(row)
  }

  const rowsTransformed = pixels.map((row) => dct1d(row))
  const dct: number[][] = Array.from({ length: PHASH_SAMPLE }, () => new Array(PHASH_SAMPLE).fill(0))
  for (let x = 0; x < PHASH_SAMPLE; x++) {
    const colTransformed = dct1d(rowsTransformed.map((row) => row[x]))
    for (let y = 0; y < PHASH_SAMPLE; y++) dct[y][x] = colTransformed[y]
  }

  const low: number[] = []
  for (let y = 0; y < PHASH_KEEP; y++) {
    for (let x = 0; x < PHASH_KEEP; x++) low.push(dct[y][x])
  }

  const sorted = [...low.slice(1)].sort((a, b) => a - b) // exclude DC term from median
  const median = sorted[Math.floor(sorted.length / 2)]

  return bitsToHex(low.map((v) => (v > median ? '1' : '0')).join(''))
}

export type MultiHash = { dhash: string; ahash: string; phash: string }

export async function computeAllHashes(imageBuffer: Buffer): Promise<MultiHash> {
  const safe = inspectImage(imageBuffer)
  if ('error' in safe) throw new Error(safe.error)
  return imageJob<MultiHash>({ op: 'hash', data: safe.data })
}

// runs inside the image worker
export async function hashImage(imageBuffer: Buffer): Promise<MultiHash> {
  const image = await Jimp.read(imageBuffer)
  const [dhash, ahash, phash] = await Promise.all([computeDHash(image), computeAHash(image), computePHash(image)])
  return { dhash, ahash, phash }
}

// ---------------------------------------------------------------------------
// OCR
// ---------------------------------------------------------------------------

let ocrWorker: Worker | null = null
let ocrWorkerPromise: Promise<Worker> | null = null

async function getOcrWorker(): Promise<Worker> {
  if (ocrWorker) return ocrWorker
  if (!ocrWorkerPromise) {
    // without an errorHandler tesseract.js rejects a failed job and then also throws from
    // its message listener, which is an uncaught exception that kills the process. the
    // rejection already reaches the caller, so the handler itself has nothing to do
    ocrWorkerPromise = createWorker('eng', 1, { langPath: ENG_LANG_DIR, cachePath: '.ocr-cache', errorHandler: () => {} })
      .then((w) => {
        ocrWorker = w
        return w
      })
      .catch((err) => {
        ocrWorkerPromise = null
        throw err
      })
  }
  return ocrWorkerPromise
}

export async function terminateOcrWorker() {
  if (ocrWorker) {
    await ocrWorker.terminate()
    ocrWorker = null
    ocrWorkerPromise = null
  }
}

// Leptonica and Tesseract (the native libs behind tesseract.js) print directly
// to stdout/stderr, bypassing any JS logger: Leptonica for multi-frame GIFs and
// transparent PNGs, Tesseract when layout analysis hands it a sliver of an image
// (a line only a couple of pixels wide, which it then skips). harmless, so these
// specific lines are filtered rather than silencing output globally. "Error in"
// lines are NOT matched, those are worth seeing.
export const OCR_NOISE = [
  /^libpng warning: /,
  /^Warning in \w+:/,
  /^Info in \w+:/,
  /^Image too small to scale!!/,
  /^Line cannot be recognized!!/,
  /^Detected \d+ diacritics/,
  /^Estimating resolution as \d+/,
  /^Error in boxClipToRectangle: box outside rectangle/,
  /^Error in pixScanForForeground: invalid box/,
  /^Error in pixRead\w*: /,
  /^Image file .* cannot be read!/,
]

// tesseract reports its own mean confidence per image. on a mixed test set every
// image that lost words sat at 87 or below and every image at 88+ was read
// perfectly, so below this the image gets extra passes with different preprocessing
export const OCR_RETRY_CONFIDENCE = 88
const OCR_TARGET_WIDTH = 1400
const OCR_MAX_SCALE = 4
const OCR_MAX_PIXELS = 4_000_000
const OCR_MAX_RETRY_PIXELS = 8_000_000
const OCR_MIN_CONTRAST = 6
const OCR_PASS_SEPARATOR = '\n|\n'

type OcrImage = Awaited<ReturnType<typeof Jimp.read>>

export function meanLuminance(img: OcrImage): number {
  const d = img.bitmap.data
  const stride = Math.max(1, Math.floor((d.length / 4) / 4096)) * 4
  let sum = 0
  let n = 0
  for (let i = 0; i < d.length; i += stride) {
    sum += d[i]
    n++
  }
  return n ? sum / n : 0
}

export function luminanceStdDev(img: OcrImage): number {
  const d = img.bitmap.data
  const stride = Math.max(1, Math.floor((d.length / 4) / 4096)) * 4
  let sum = 0
  let sumSq = 0
  let n = 0
  for (let i = 0; i < d.length; i += stride) {
    sum += d[i]
    sumSq += d[i] * d[i]
    n++
  }
  if (!n) return 0
  const mean = sum / n
  return Math.sqrt(Math.max(0, sumSq / n - mean * mean))
}

export function otsuThreshold(img: OcrImage): number {
  const d = img.bitmap.data
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < d.length; i += 4) hist[d[i]]++
  const total = d.length / 4
  let sum = 0
  for (let i = 0; i < 256; i++) sum += i * hist[i]
  let wB = 0
  let sumB = 0
  let best = 0
  let threshold = 128
  for (let t = 0; t < 256; t++) {
    wB += hist[t]
    if (!wB) continue
    const wF = total - wB
    if (!wF) break
    sumB += t * hist[t]
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2
    if (between > best) {
      best = between
      threshold = t
    }
  }
  return threshold
}

export function flattenOntoWhite(img: OcrImage): void {
  const d = img.bitmap.data
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3]
    if (a === 255) continue
    const k = a / 255
    d[i] = Math.round(d[i] * k + 255 * (1 - k))
    d[i + 1] = Math.round(d[i + 1] * k + 255 * (1 - k))
    d[i + 2] = Math.round(d[i + 2] * k + 255 * (1 - k))
    d[i + 3] = 255
  }
}

// greyscale, flatten transparency onto white, invert light-on-dark, upscale small
// images, stretch contrast, optionally binarize. throws on images too large to be
// worth a second pass
export async function prepareForOcr(buf: Buffer, opts: { binarize?: boolean } = {}): Promise<Buffer> {
  const img = await Jimp.read(buf)
  if (img.width * img.height > OCR_MAX_RETRY_PIXELS) throw new Error('image too large for retry pass')
  flattenOntoWhite(img)
  img.greyscale()
  if (luminanceStdDev(img) < OCR_MIN_CONTRAST) throw new Error('image has no contrast to read')
  if (meanLuminance(img) < 115) img.invert()
  if (img.width < OCR_TARGET_WIDTH) {
    const scale = Math.min(OCR_MAX_SCALE, OCR_TARGET_WIDTH / img.width, Math.sqrt(OCR_MAX_PIXELS / (img.width * img.height)))
    if (scale > 1.05) img.resize({ w: Math.round(img.width * scale), h: Math.round(img.height * scale) })
  }
  img.normalize()
  if (opts.binarize) {
    const t = otsuThreshold(img)
    const d = img.bitmap.data
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = d[i] > t ? 255 : 0
  }
  return img.getBuffer('image/png')
}

const OCR_TIMEOUT_MS = 30_000

function discardOcrWorker(worker: Worker) {
  if (ocrWorker !== worker) return
  ocrWorker = null
  ocrWorkerPromise = null
  void worker.terminate().catch(() => {})
}

// a hung job would block the queue for every server, so the worker is thrown away with it
async function recognizePass(worker: Worker, input: Buffer, psm: PSM) {
  let timer: NodeJS.Timeout | undefined
  const job = worker.setParameters({ tessedit_pageseg_mode: psm }).then(() => worker.recognize(input))
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      discardOcrWorker(worker)
      reject(new Error('ocr timed out'))
    }, OCR_TIMEOUT_MS)
  })
  try {
    return (await Promise.race([job, timeout])).data
  } finally {
    clearTimeout(timer)
  }
}

const prepared = async (data: Buffer, binarize: boolean) =>
  asBuffer(await imageJob<Uint8Array>({ op: 'prepare', data, binarize }))

// the worker thread's output reaches this process asynchronously, so suppression
// stays on across every pass and for a moment after the last one
const OCR_OUTPUT_GRACE_MS = 40

async function recognizeWithRetries(worker: Worker, imageBuffer: Buffer): Promise<string> {
  const first = await recognizePass(worker, imageBuffer, PSM.AUTO)
  const texts = [first.text ?? '']
  if (first.confidence < OCR_RETRY_CONFIDENCE) {
    try {
      texts.push((await recognizePass(worker, await prepared(imageBuffer, false), PSM.SPARSE_TEXT)).text ?? '')
      texts.push((await recognizePass(worker, await prepared(imageBuffer, true), PSM.SINGLE_BLOCK)).text ?? '')
    } catch {
      // a failed retry pass should never lose the first pass's text
    } finally {
      // a discarded worker never answers
      if (ocrWorker === worker) await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO }).catch(() => {})
    }
  }
  return texts.join(OCR_PASS_SEPARATOR)
}

async function ocrImageUnlocked(imageBuffer: Buffer): Promise<string> {
  const worker = await getOcrWorker()
  return withSuppressedNoise(OCR_NOISE, async () => {
    try {
      return await recognizeWithRetries(worker, imageBuffer)
    } finally {
      await new Promise((resolve) => setTimeout(resolve, OCR_OUTPUT_GRACE_MS))
    }
  })
}

// one image at a time: the retry passes switch the shared worker's page
// segmentation mode, so overlapping calls would trample each other
const ocrQueue = new JobQueue(21)

export function ocrImage(imageBuffer: Buffer): Promise<string> {
  return ocrQueue.run(() => ocrImageUnlocked(imageBuffer))
}

// ---------------------------------------------------------------------------
// heuristic lexicon
// ---------------------------------------------------------------------------

type Category = { name: string; weight: number; patterns: RegExp[] }

// crypto-specific vocabulary - near-zero legitimate use in a normal Discord message,
// unlike "giveaway"/"prize"/"claim" which real server contests also use
const HARD_CRYPTO_PATTERNS = [
  /\bbtc\b/i,
  /\bbitcoin\b/i,
  /\beth(ereum)?\b/i,
  /\busdt\b/i,
  /connect\s?(your)?\s?wallet/i,
  /verify\s?(your)?\s?wallet/i,
  /double\s?(your|my)?\s?(crypto|btc|eth|bitcoin|money)/i,
]

const CATEGORIES: Category[] = [
  {
    name: 'brand_impersonation',
    weight: 30,
    patterns: [
      /mr\.?\s?beast/i,
      /jimmy\s?donaldson/i,
      /beast\s?games/i,
      /feastables/i,
      /andrew\s?tate/i,
      /elon\s?musk/i,
    ],
  },
  {
    // the "we are pleased to announce..." template shows up across whatever celebrity is
    // being impersonated this week - this catches the template itself, not a specific name,
    // so a brand-new impersonation target doesn't need a code change to be caught
    name: 'scam_announcement_opener',
    weight: 30,
    patterns: [/pleased to announce/i, /excited to announce/i],
  },
  {
    name: 'crypto_giveaway',
    weight: 30,
    patterns: [
      /give[\s-]?away|giveway/i, // giveaway, give away, give-away, and the typo "giveway" - not "give way" (traffic/yielding)
      /air\s?drop/i,
      /\bfree\s+mint(?:ing)?\b/i,
      /claim\s?(your)?\s?(reward|prize|crypto|btc|eth)/i,
      ...HARD_CRYPTO_PATTERNS,
      /\$\s?\d[\d,]{2,}([,.]\d+)?\s?(million|giveaway|btc|eth)?/i,
    ],
  },
  {
    name: 'urgency',
    weight: 20,
    patterns: [
      /\bact now\b/i,
      /\bhurry\b/i,
      /\bonly today\b/i,
      /\bexpires? in\b/i,
      /\blimited time\b/i,
      /\bfirst \d{1,4}\b/i,
      /\bwithin \d+ (minutes?|hours?)\b/i,
      /\b(?:selection|spots?|slots?|supply|availability)\s+(?:is|are)\s+(?:very\s+)?limited\b/i,
      /\blimited\s+(?:spots?|slots?|supply|availability)\b/i,
      /\bsecure\s+your\s+(?:spot|slot|place)\b/i,
    ],
  },
  {
    name: 'external_funnel',
    weight: 20,
    patterns: [/t\.me\//i, /telegram/i, /bit\.ly\//i, /tinyurl/i, /discord\.gg\/[a-z0-9]+/i, /scan\s?(this|the)?\s?qr/i],
  },
]

// zero-width/invisible formatting characters used to break up substring matches
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u2060\u180E]/g

// applied to every input, OCR included - these are deterministic and can't invent
// a keyword that wasn't there (NFKC folds fullwidth/compatibility characters only)
function normalizeSafe(text: string): string {
  return text.normalize('NFKC').replace(ZERO_WIDTH_RE, '')
}

// visually-identical Cyrillic letters sometimes used to spoof Latin text
const HOMOGLYPHS: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', к: 'k', м: 'm', т: 't', н: 'h', в: 'b', і: 'i', ѕ: 's', ј: 'j',
}
const LEETSPEAK: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', $: 's', '@': 'a' }

function foldHomoglyphsAndLeet(text: string): string {
  let out = ''
  for (const ch of text) out += HOMOGLYPHS[ch] ?? LEETSPEAK[ch] ?? ch
  return out
}

// "m r b e a s t" -> "mrbeast" - collapses 3+ single-letter tokens in a row.
// Only meaningful on text a person actually typed; on OCR noise this would risk
// gluing stray misread characters into an accidental keyword match, so it's
// aggressive-mode only (see the `aggressive` param on scoreOcrText below).
function collapseSpacedLetters(text: string): string {
  return text.replace(/\b(?:[a-z]\s){2,}[a-z]\b/gi, (m) => m.replace(/\s+/g, ''))
}

export type HeuristicResult = { score: number; hits: string[] }

/**
 * `aggressive` enables leetspeak/homoglyph folding and spaced-letter collapsing -
 * evasions a person deliberately typing text would use. Leave it off for OCR
 * output: tesseract already introduces noise, and reconstructing words from
 * garbled digits/symbols risks assembling a false keyword match out of text that
 * was never actually there. Safe normalization (unicode NFKC, zero-width strip)
 * always applies either way.
 */
export function normalizeForMatching(rawText: string, aggressive: boolean): string {
  let text = normalizeSafe(rawText).toLowerCase()
  if (aggressive) {
    text = collapseSpacedLetters(text)
    text = foldHomoglyphsAndLeet(text)
  }
  return text
}

export function scoreOcrText(rawText: string, opts: { aggressive?: boolean } = {}): HeuristicResult {
  const text = normalizeForMatching(rawText, !!opts.aggressive)
  const hits: string[] = []
  let score = 0

  for (const category of CATEGORIES) {
    if (category.patterns.some((p) => p.test(text))) {
      hits.push(category.name)
      score += category.weight
    }
  }

  const hasBrand = hits.includes('brand_impersonation')
  const hasOpener = hits.includes('scam_announcement_opener')
  const hasCryptoOrFunnel = hits.includes('crypto_giveaway') || hits.includes('external_funnel')
  const hasHardCrypto = HARD_CRYPTO_PATTERNS.some((p) => p.test(text))

  // a named brand is already a strong, rare signal, so it can pair with any crypto/funnel hit.
  // the generic opener is weaker and much more common in legitimate announcements, so it's only
  // trusted alongside unambiguous crypto vocabulary - never alongside a funnel link alone, since
  // discord.gg/t.me links show up constantly in real "pleased to announce our partner server" posts
  const hosts = extractHosts(text)
  const hasGiftPhishing = detectGiftPhishing(text, hosts)
  if (hasGiftPhishing) {
    hits.push('gift_phishing')
    score += GIFT_PHISHING_WEIGHT
  }

  const hasUrgency = hits.includes('urgency')
  const hasSoftCrypto = hits.includes('crypto_giveaway')
  const hasWeb3Phishing = detectWeb3Phishing(text, hosts)
  if (hasWeb3Phishing) {
    hits.push('web3_phishing')
    score += WEB3_PHISHING_WEIGHT
  }

  // a throwaway-hosted mint page is only trusted as a signal alongside a second one,
  // since developers also share demos on those hosts
  const web3Qualifies = hasWeb3Phishing && (hasOpener || hasUrgency || hasBrand || hasSoftCrypto)
  const qualifies = (hasBrand && hasCryptoOrFunnel) || (hasOpener && hasHardCrypto) || hasGiftPhishing || web3Qualifies
  if (!qualifies) score = Math.min(score, 25)

  return { score: Math.min(score, 100), hits }
}

// ---------------------------------------------------------------------------
// gift / nitro phishing: bait wording plus a link that does not go where it claims
// ---------------------------------------------------------------------------

const GIFT_PHISHING_WEIGHT = 60

// the real domains of the brands these scams impersonate; subdomains are allowed
const OFFICIAL_HOSTS = [
  'discord.com', 'discordapp.com', 'discordapp.net', 'discord.gg', 'discord.gift', 'discord.media',
  'discord.new', 'discord.dev', 'discord.design', 'discord.store', 'discordcdn.com', 'discordstatus.com',
  'steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'steamgames.com', 'valvesoftware.com',
]

// ordinary sites that show up next to real giveaway talk; not worth treating as suspicious
const TRUSTED_HOSTS = [
  'youtube.com', 'youtu.be', 'twitch.tv', 'twitter.com', 'x.com', 'reddit.com', 'github.com', 'imgur.com',
  'tenor.com', 'giphy.com', 'wikipedia.org', 'epicgames.com', 'humblebundle.com', 'gog.com', 'itch.io',
  'spotify.com', 'google.com',
]

// bare-domain matching would otherwise treat "notes.txt" as a link
const NOT_TLDS = new Set(['txt', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'mp4', 'mp3', 'pdf', 'zip', 'exe', 'js', 'ts', 'py', 'md', 'json', 'html', 'css', 'doc', 'docx', 'csv', 'log'])

// the lookbehind keeps a match from starting in the middle of a dotted run, which would make a
// long run like "a.a.a.a..." cost a full scan from every character (quadratic)
const HOST_RE = /(?<![a-z0-9.-])(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?![a-z0-9-])/g

const GIFT_BAIT = [
  /\b(?:free|claim|redeem|gift(?:ed|s)?|giving|giveaway)\b.{0,30}\bnitro\b/,
  /\bnitro\b.{0,30}\b(?:free|claim|redeem|gift|giveaway|months?)\b/,
  /\bsteam\b.{0,30}\b(?:gift|giveaway|free|wallet|card)\b/,
  /\b(?:free|claim|redeem)\b.{0,20}\bsteam\b/,
  /\b(?:cs\s?go|cs2)\b.{0,40}\b(?:skins?|knife|trade|giveaway|case)\b/,
]

const LOOKALIKE_WORDS = /\b(?:nitro|gift|claim|redeem|steam|skins?|trade|airdrop|free)\b/

const IMPERSONATED = ['discord', 'steamcommunity', 'steampowered']

function hostIn(host: string, list: string[]): boolean {
  return list.some((d) => host === d || host.endsWith('.' + d))
}

export function extractHosts(text: string): string[] {
  if (!text.includes('.')) return []
  const hosts = new Set<string>()
  for (const m of text.matchAll(HOST_RE)) {
    const host = m[1]
    if (!NOT_TLDS.has(host.slice(host.lastIndexOf('.') + 1))) hosts.add(host)
  }
  return [...hosts]
}

// optimal string alignment distance: a swapped pair of letters counts as one edit
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

export function looksLikeBrandHost(host: string): boolean {
  if (hostIn(host, OFFICIAL_HOSTS)) return false
  return host.split(/[.-]/).some((token) => {
    if (token.includes('nitro')) return true
    return IMPERSONATED.some((brand) => {
      if (token.includes(brand)) return true
      if (Math.abs(token.length - brand.length) > 2) return false
      const allowed = brand.length >= 12 || token.length >= 8 ? 2 : 1
      return editDistance(token, brand) <= allowed
    })
  })
}

export function detectGiftPhishing(text: string, hosts: string[] = extractHosts(text)): boolean {
  const suspicious = hosts.filter((h) => !hostIn(h, OFFICIAL_HOSTS) && !hostIn(h, TRUSTED_HOSTS))
  if (!suspicious.length) return false
  if (GIFT_BAIT.some((p) => p.test(text))) return true
  return suspicious.some(looksLikeBrandHost) && LOOKALIKE_WORDS.test(text)
}

// ---------------------------------------------------------------------------
// web3 phishing: mint / airdrop wording pointing at a throwaway page or a fake brand
// ---------------------------------------------------------------------------

const WEB3_PHISHING_WEIGHT = 40

// free hosts that phishing pages are spun up on; the generated subdomain is the tell
const FREE_HOSTING_HOSTS = [
  'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev', 'github.io', 'gitlab.io', 'glitch.me', 'web.app',
  'firebaseapp.com', 'herokuapp.com', 'onrender.com', 'replit.app', 'replit.dev', 'repl.co', 'surge.sh',
  'wixsite.com', 'weebly.com', 'blogspot.com', 'carrd.co', 'webflow.io', 'framer.app', 'framer.website',
  'notion.site', 'godaddysites.com', '000webhostapp.com', 'ngrok.io', 'ngrok-free.app', 'trycloudflare.com',
]

const OFFICIAL_WEB3_HOSTS = [
  'opensea.io', 'metamask.io', 'uniswap.org', 'pancakeswap.finance', 'trustwallet.com', 'coinbase.com',
  'binance.com', 'etherscan.io',
]

const WEB3_IMPERSONATED = ['opensea', 'metamask', 'uniswap', 'pancakeswap', 'trustwallet', 'coinbase', 'binance']

const WEB3_BAIT = [
  /\bfree\s+mint(?:ing)?\b/,
  /\bmint(?:ing)?\s+(?:page|here|now|link|live|opportunity)\b/,
  /\bminting\b/,
  /\bnfts?\b/,
  /\b(?:opensea|metamask|uniswap|pancakeswap|trust\s?wallet|coinbase|binance)\b/,
  /\bair\s?drop\b/,
  /\b(?:white|allow)\s?list\b/,
  /\bclaim\b.{0,20}\b(?:tokens?|nfts?|airdrop)\b/,
  /\b(?:connect|verify)\s+(?:your\s+)?wallet\b/,
]

function impersonates(host: string, brands: string[], officialHosts: string[]): boolean {
  if (hostIn(host, officialHosts)) return false
  return host.split(/[.-]/).some((token) =>
    brands.some((brand) => {
      if (token.includes(brand)) return true
      if (Math.abs(token.length - brand.length) > 2) return false
      return editDistance(token, brand) <= (brand.length >= 8 ? 2 : 1)
    }),
  )
}

export function looksLikeWeb3Host(host: string): boolean {
  return impersonates(host, WEB3_IMPERSONATED, OFFICIAL_WEB3_HOSTS)
}

export function detectWeb3Phishing(text: string, hosts: string[] = extractHosts(text)): boolean {
  const suspicious = hosts.filter((h) => hostIn(h, FREE_HOSTING_HOSTS) || looksLikeWeb3Host(h))
  if (!suspicious.length) return false
  return WEB3_BAIT.some((p) => p.test(text))
}

// ---------------------------------------------------------------------------
// combined evaluation
// ---------------------------------------------------------------------------

export type KnownHash = { id: number; label: string; dhash: string; ahash: string | null; phash: string | null }
export type AlgoMatch = { algo: 'dhash' | 'ahash' | 'phash'; distance: number }
export type ImageMatch = { hash: KnownHash; perAlgo: AlgoMatch[]; agreeing: AlgoMatch[] }

export type EvaluationResult = {
  hashes: MultiHash | null
  decodeError: string | null
  ocrText: string
  ocrSkipped: boolean
  heuristic: HeuristicResult
  bestMatch: ImageMatch | null
  imageMatched: boolean
  flagged: boolean
  reason: string
}

function matchAgainstKnownHash(hashes: MultiHash, known: KnownHash, looseMax: number): ImageMatch {
  const perAlgo: AlgoMatch[] = [{ algo: 'dhash', distance: hammingDistance(hashes.dhash, known.dhash) }]
  if (known.ahash) perAlgo.push({ algo: 'ahash', distance: hammingDistance(hashes.ahash, known.ahash) })
  if (known.phash) perAlgo.push({ algo: 'phash', distance: hammingDistance(hashes.phash, known.phash) })
  return { hash: known, perAlgo, agreeing: perAlgo.filter((a) => a.distance <= looseMax) }
}

// one algo very tight, or two-plus agree at the normal threshold
function isConfidentMatch(m: ImageMatch, strictMax: number): boolean {
  return m.agreeing.some((a) => a.distance <= strictMax) || m.agreeing.length >= 2
}

const IMAGE_CACHE_MAX = 300
const IMAGE_CACHE_TTL_MS = 30 * 60_000
const hashCache = new AsyncCache<Awaited<ReturnType<typeof computeAllHashes>>>(IMAGE_CACHE_MAX, IMAGE_CACHE_TTL_MS)
const ocrCache = new AsyncCache<string>(IMAGE_CACHE_MAX, IMAGE_CACHE_TTL_MS)

export async function evaluateImage(
  imageBuffer: Buffer,
  knownHashes: KnownHash[],
  opts: { phashDistanceMax: number; ocrScoreMin: number },
): Promise<EvaluationResult> {
  const looseMax = opts.phashDistanceMax
  const strictMax = Math.max(0, Math.floor(looseMax / 2))

  // hashes and OCR text depend only on the bytes, so identical images (a raid
  // reposting one file, or the same image in several channels) are analyzed once
  const key = createHash('sha256').update(imageBuffer).digest('hex')
  const safe = inspectImage(imageBuffer)
  const data = 'data' in safe ? safe.data : null
  let hashes: MultiHash | null = null
  let decodeError: string | null = 'error' in safe ? safe.error : null
  if (data) {
    try {
      hashes = await hashCache.get(key, () => computeAllHashes(data))
    } catch (err) {
      // an image this decoder can't read must not escape scanning: fall through to OCR,
      // whose reader handles some formats the hasher doesn't
      decodeError = err instanceof Error ? err.message : String(err)
    }
  }

  let bestMatch: ImageMatch | null = null
  let bestConfident = false
  for (const kh of hashes ? knownHashes : []) {
    const m = matchAgainstKnownHash(hashes!, kh, looseMax)
    const confident = isConfidentMatch(m, strictMax)
    const minDist = Math.min(...m.perAlgo.map((a) => a.distance))
    const bestMinDist = bestMatch ? Math.min(...bestMatch.perAlgo.map((a) => a.distance)) : Infinity
    if (!bestMatch || (confident && !bestConfident) || (confident === bestConfident && minDist < bestMinDist)) {
      bestMatch = m
      bestConfident = confident
    }
  }

  const imageMatched = bestMatch !== null && bestConfident

  // a confident hash match is already enough to flag - skip the OCR worker (the
  // slow, single-threaded part of this pipeline) unless we actually need its signal
  const ocrSkipped = imageMatched
  const ocrText = ocrSkipped || !data ? '' : await ocrCache.get(key, () => ocrImage(data)).catch(() => '')

  const heuristic = scoreOcrText(ocrText)
  const textMatched = heuristic.score >= opts.ocrScoreMin
  const flagged = imageMatched || textMatched

  let reason = 'no match'
  if (imageMatched && textMatched) {
    reason = `image matched "${bestMatch!.hash.label}" (${describeMatch(bestMatch!)}) and text heuristic scored ${heuristic.score}`
  } else if (imageMatched) {
    reason = `image matched "${bestMatch!.hash.label}" (${describeMatch(bestMatch!)})`
  } else if (textMatched) {
    reason = `text heuristic scored ${heuristic.score} on [${heuristic.hits.join(', ')}]`
  }

  return { hashes, decodeError, ocrText, ocrSkipped, heuristic, bestMatch, imageMatched, flagged, reason }
}

// an image match outranks a text flag, which outranks nothing; ties go to the higher text score
function pickRepresentative(results: EvaluationResult[]): EvaluationResult {
  const rank = (r: EvaluationResult) => (r.imageMatched ? 2 : 0) + (r.flagged ? 1 : 0)
  return results.reduce((best, r) => (rank(r) > rank(best) || (rank(r) === rank(best) && r.heuristic.score > best.heuristic.score) ? r : best))
}

// the entry point for attachments: an animated webp is scanned as the pictures it shows, and
// anything else goes straight to evaluateImage
export async function evaluateAttachment(
  imageBuffer: Buffer,
  knownHashes: KnownHash[],
  opts: { phashDistanceMax: number; ocrScoreMin: number },
): Promise<EvaluationResult> {
  if (!isAnimatedWebp(imageBuffer)) return evaluateImage(imageBuffer, knownHashes, opts)
  const rendered = await imageJob<Uint8Array[]>({ op: 'frames', data: imageBuffer }).catch(() => [])
  const frames = rendered.map(asBuffer)
  if (frames.length === 0) return evaluateImage(imageBuffer, knownHashes, opts)
  const results: EvaluationResult[] = []
  for (const frame of frames) {
    const result = await evaluateImage(frame, knownHashes, opts)
    results.push(result)
    if (result.imageMatched) break
  }
  return pickRepresentative(results)
}

function describeMatch(m: ImageMatch): string {
  return m.perAlgo.map((a) => `${a.algo}=${a.distance}`).join(', ')
}