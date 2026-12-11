export const clip = (s: string, max = 1000) => (s.length > max ? `${s.slice(0, max - 3)}...` : s)

const DURATION_UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }
export const MAX_TIMEOUT_MS = 28 * 86_400_000

export const MAX_TEMPBAN_MS = 365 * 86_400_000

export function parseDurationUpTo(input: string, maxMs: number): number | null {
  const m = /^\s*(\d+)\s*([smhdw])?\s*$/i.exec(input)
  if (!m) return null
  const ms = Number(m[1]) * DURATION_UNITS[(m[2] ?? 'm').toLowerCase()]
  return ms > 0 && ms <= maxMs ? ms : null
}

export function parseDuration(input: string): number | null {
  return parseDurationUpTo(input, MAX_TIMEOUT_MS)
}

export function formatDuration(ms: number): string {
  const parts: string[] = []
  let rest = ms
  for (const [label, size] of [['w', 604_800_000], ['d', 86_400_000], ['h', 3_600_000], ['m', 60_000], ['s', 1000]] as const) {
    const n = Math.floor(rest / size)
    if (n > 0) {
      parts.push(`${n}${label}`)
      rest -= n * size
    }
  }
  return parts.join(' ') || '0s'
}

const INVITE_RE = /(?:discord(?:app)?\.com\/invite|discord\.gg|discord\.me|dsc\.gg)\/([a-z0-9-]+)/gi

export function extractInviteCodes(content: string): string[] {
  return [...new Set([...content.matchAll(INVITE_RE)].map((m) => m[1]))]
}

/** Removes every entry whose `expires` has passed. Returns how many were removed. */
export function pruneExpiredEntries<K>(cache: Map<K, { expires: number }>, now: number): number {
  let removed = 0
  for (const [key, entry] of cache) {
    if (entry.expires <= now) {
      cache.delete(key)
      removed++
    }
  }
  return removed
}

export type JoinState = { joins: { id: string; ts: number }[]; activeUntil: number }

export function registerYoungJoin(
  state: JoinState,
  id: string,
  now: number,
  burst: number,
  windowMs: number,
): { targets: string[]; wasActive: boolean } | null {
  state.joins = state.joins.filter((j) => now - j.ts <= windowMs)
  state.joins.push({ id, ts: now })

  const wasActive = now < state.activeUntil
  if (!wasActive && state.joins.length < burst) return null

  const targets = state.joins.map((j) => j.id)
  state.joins = []
  state.activeUntil = now + windowMs
  return { targets, wasActive }
}

// ---------------------------------------------------------------------------
// Suppress matching lines written to stdout/stderr for the duration of an
// async call - used to silence noisy-but-harmless native-library log lines
// (Leptonica's "Warning in gifToPix: ..." etc from tesseract.js's OCR) that
// print directly, bypassing any JS-level logger callback.
//
// Reference-counted rather than naive capture/restore: concurrent calls (two
// images scanned from different messages around the same time) can overlap
// without being properly nested, and a plain "save then restore the previous
// value" approach breaks under that overlap - whichever call finishes last
// can restore a stale, already-patched function instead of the real
// original, permanently wrapping process.stdout.write for the rest of the
// process. Counting active callers and only patching/restoring on the
// 0-to-1 and 1-to-0 transitions avoids that regardless of completion order.
// ---------------------------------------------------------------------------

let suppressionDepth = 0
let originalStdoutWrite: typeof process.stdout.write | null = null
let originalStderrWrite: typeof process.stderr.write | null = null

function matchesNoise(chunk: unknown, patterns: RegExp[]): boolean {
  const text = typeof chunk === 'string' ? chunk : String(chunk ?? '')
  return patterns.some((p) => p.test(text))
}

export async function withSuppressedNoise<T>(patterns: RegExp[], fn: () => Promise<T>): Promise<T> {
  if (suppressionDepth === 0) {
    // capture the raw reference, NOT a .bind() of it - bind() always returns a
    // new function object, so restoring "write = original.bind(...)" would
    // never be reference-equal to the true original, just something that
    // behaves like it. apply() at call time preserves `this` without that.
    originalStdoutWrite = process.stdout.write
    originalStderrWrite = process.stderr.write
    const stdoutOrig = originalStdoutWrite
    const stderrOrig = originalStderrWrite
    process.stdout.write = function (chunk: unknown, ...args: unknown[]) {
      if (matchesNoise(chunk, patterns)) return true
      return (stdoutOrig as any).apply(process.stdout, [chunk, ...args])
    } as typeof process.stdout.write
    process.stderr.write = function (chunk: unknown, ...args: unknown[]) {
      if (matchesNoise(chunk, patterns)) return true
      return (stderrOrig as any).apply(process.stderr, [chunk, ...args])
    } as typeof process.stderr.write
  }
  suppressionDepth++
  try {
    return await fn()
  } finally {
    suppressionDepth--
    if (suppressionDepth === 0) {
      if (originalStdoutWrite) process.stdout.write = originalStdoutWrite
      if (originalStderrWrite) process.stderr.write = originalStderrWrite
      originalStdoutWrite = null
      originalStderrWrite = null
    }
  }
}

// ---------------------------------------------------------------------------
// Word-level diff, for highlighting what changed between an edited message's
// before/after content. LCS-based, standard algorithm. Diffs on words only -
// whitespace is normalized to single spaces in the rendered output. This is a
// visual aid for the log embed, not a byte-perfect reconstruction; the exact
// original text is still stored untouched in audit_logs/message_cache.
// ---------------------------------------------------------------------------

export type DiffOp = { text: string; type: 'same' | 'removed' | 'added' }

function words(text: string): string[] {
  return text.split(/\s+/).filter((w) => w.length > 0)
}

export function diffWords(before: string, after: string): DiffOp[] {
  const a = words(before)
  const b = words(after)

  // equal leading words are always matched first, so skipping them leaves the result
  // unchanged and keeps the table to whatever follows the first edit. the unchanged end
  // is deliberately not skipped: that can pick a different (equally short) alignment
  let head = 0
  const shortest = Math.min(a.length, b.length)
  while (head < shortest && a[head] === b[head]) head++
  const tailA = a.length
  const tailB = b.length

  const raw: DiffOp[] = []
  for (let k = 0; k < head; k++) raw.push({ text: a[k], type: 'same' })

  const n = tailA - head
  const m = tailB - head
  const width = m + 1
  // lcs lengths never exceed the shorter side, so a narrow typed array is enough
  const dp = Math.min(n, m) < 65535 ? new Uint16Array((n + 1) * width) : new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    const word = a[head + i]
    const row = i * width
    const below = row + width
    for (let j = m - 1; j >= 0; j--) {
      dp[row + j] = word === b[head + j] ? dp[below + j + 1] + 1 : Math.max(dp[below + j], dp[row + j + 1])
    }
  }

  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[head + i] === b[head + j]) {
      raw.push({ text: a[head + i], type: 'same' })
      i++
      j++
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      raw.push({ text: a[head + i], type: 'removed' })
      i++
    } else {
      raw.push({ text: b[head + j], type: 'added' })
      j++
    }
  }
  while (i < n) {
    raw.push({ text: a[head + i], type: 'removed' })
    i++
  }
  while (j < m) {
    raw.push({ text: b[head + j], type: 'added' })
    j++
  }

  for (let k = tailA; k < a.length; k++) raw.push({ text: a[k], type: 'same' })

  // coalesce adjacent same-type words into phrases, so markup wraps a whole
  // changed run instead of one marker per word
  const merged: DiffOp[] = []
  for (const op of raw) {
    const last = merged[merged.length - 1]
    if (last && last.type === op.type) last.text += ' ' + op.text
    else merged.push({ ...op })
  }
  return merged
}

/** Renders one side of a diff as Discord markdown - bold+underline on whatever changed. */
export function renderDiffSide(ops: DiffOp[], side: 'before' | 'after'): string {
  const skip = side === 'before' ? 'added' : 'removed'
  return ops
    .filter((o) => o.type !== skip)
    .map((o) => (o.type === 'same' ? o.text : `__**${o.text}**__`))
    .join(' ')
}

export type ModDmAction = 'kicked' | 'banned' | 'warned'

export const MOD_ACTION_DM = (guildName: string, action: ModDmAction, reason: string) =>
  action === 'warned'
    ? `You have received a warning in **${guildName}**.\n\nReason: ${reason}`
    : `You have been ${action} from **${guildName}**.\n\nReason: ${reason}`

export const WORD_FILTER_WARN_DM = (guildName: string, timeoutMs?: number) => {
  const base = `You have been warned in **${guildName}** for using a slur/banned word. Watch your language next time.`
  if (!timeoutMs) return base
  const minutes = Math.max(1, Math.round(timeoutMs / 60_000))
  return `${base} You have also been timed out for ${minutes} minute${minutes === 1 ? '' : 's'}.`
}

export const JOIN_GATE_KICK_DM = (guildName: string) =>
  `You were removed from **${guildName}** because your account is new and many new accounts joined at once, which the server treats as a possible raid.`

type CacheEntry<V> = { expires: number; done: boolean; value?: V; promise?: Promise<V> }

export class AsyncCache<V> {
  private entries = new Map<string, CacheEntry<V>>()

  constructor(
    private max: number,
    private ttlMs: number,
    private now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size
  }

  get(key: string, compute: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key)
    if (hit && hit.expires > this.now()) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit.done ? Promise.resolve(hit.value as V) : (hit.promise as Promise<V>)
    }
    if (hit) this.entries.delete(key)

    const entry: CacheEntry<V> = { expires: this.now() + this.ttlMs, done: false }
    const promise = compute()
    entry.promise = promise
    this.entries.set(key, entry)
    promise.then(
      (value) => {
        entry.value = value
        entry.done = true
        entry.promise = undefined
      },
      () => {
        if (this.entries.get(key) === entry) this.entries.delete(key)
      },
    )
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string)
    return promise
  }
}