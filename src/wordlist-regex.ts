export type BuildOptions = {
  leet?: boolean
  gap?: boolean
  repeat?: number
  boundaries?: boolean
  maxLength?: number
}

export type BuildResult = {
  patterns: string[]
  skipped: string[]
  unsafe: string[]
  entries: Array<{ pattern: string; terms: string[] }>
}

type Resolved = Required<BuildOptions>
type Node = { end: boolean; kids: Map<string, Node> }

export const LEET: Record<string, string> = { a: '@4', e: '3', i: '1!', l: '1', o: '0', s: '$5', t: '7' }
export const GAP = '[\\s._-]{0,2}'
export const SEP = '[\\s._-]{0,3}'
export const DIGIT_GUARD = '(?![\\d$][\\d$\\s._-]{0,32}(?![a-z0-9@]))'
// the guard as it was before it was bounded, kept so stored patterns can be upgraded in place
export const OLD_DIGIT_GUARD = '(?![\\d$][\\d$\\s._-]*(?![a-z0-9@]))'
export const LEFT = '(?<![a-z0-9])'
export const RIGHT = '(?![a-z0-9])'

const newNode = (): Node => ({ end: false, kids: new Map() })

function escapeLiteral(c: string): string {
  return c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeClassChar(c: string): string {
  return /[\\\]^-]/.test(c) ? '\\' + c : c
}

type Letter = { ch: string; n: number }
// null is an optional separator
type Unit = Letter | null

const charsFor = (ch: string, o: Resolved) => (o.leet && LEET[ch] ? ch + LEET[ch] : ch)

function toUnits(word: string, o: Resolved): Unit[] {
  // stacked separators backtrack exponentially, so a run of them becomes one
  const text = word.replace(/[\s._-]+/g, (m) => (o.gap || /[\s-]/.test(m) ? ' ' : m))
  const units: Unit[] = []
  for (const ch of text) {
    const last = units[units.length - 1]
    if (ch === ' ') units.push(null)
    else if (o.repeat > 1 && last?.ch === ch) last.n++
    else units.push({ ch, n: 1 })
  }
  return units
}

function toAtom(u: Unit, o: Resolved): string {
  if (!u) return SEP
  const chars = charsFor(u.ch, o)
  const a = chars.length > 1 ? `[${[...chars].map(escapeClassChar).join('')}]` : escapeLiteral(u.ch)
  if (o.repeat <= 1) return a
  if (u.n === 1) return `${a}{1,${o.repeat}}`
  // one counted atom for the whole run, separate x{1,R} atoms can split the same text many ways
  if (o.gap) return `${a}(?:${GAP}${a}){${u.n - 1},${u.n * o.repeat - 1}}`
  return `${a}{${u.n},${u.n * o.repeat}}`
}

// under repeat, neighbours that match the same character multiply the backtracking, and separate
// chains of them multiply each other, so a word gets one short chain at most
function isUnsafe(word: string, o: Resolved): boolean {
  const letters = toUnits(word, o).filter((u): u is Letter => u !== null)
  if (!letters.length) return true
  if (o.repeat <= 1) return false
  const links: number[] = []
  for (let i = 1; i < letters.length; i++) {
    const next = charsFor(letters[i].ch, o)
    if ([...charsFor(letters[i - 1].ch, o)].some((c) => next.includes(c))) links.push(i)
  }
  if (!links.length) return false
  if (links.length > 2 || (links.length === 2 && links[1] !== links[0] + 1)) return true
  return letters.slice(links[0] - 1, links[links.length - 1] + 1).some((u) => u.n > 3)
}

function insert(root: Node, atoms: string[]): void {
  let n = root
  for (const a of atoms) {
    let k = n.kids.get(a)
    if (!k) {
      k = newNode()
      n.kids.set(a, k)
    }
    n = k
  }
  n.end = true
}

function serialize(n: Node, gap: string): string {
  const parts: string[] = []
  const singles: string[] = []
  const entries = [...n.kids].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
  for (const [atom, kid] of entries) {
    if (!kid.kids.size && /^[a-z0-9]$/.test(atom)) {
      singles.push(atom)
      continue
    }
    parts.push(kid.kids.size ? atom + gap + serialize(kid, gap) : atom)
  }
  if (singles.length === 1) parts.push(singles[0])
  else if (singles.length > 1) parts.push(`[${singles.join('')}]`)
  if (n.end) return `(?:${parts.join('|')})?`
  return parts.length === 1 ? parts[0] : `(?:${parts.join('|')})`
}

type Term = { text: string; openLeft: boolean; openRight: boolean }

export function parseTerms(raw: string): Term[] {
  const seen = new Set<string>()
  const out: Term[] = []
  for (let line of raw.split(/[\r\n,]+/)) {
    line = line.trim().toLowerCase()
    if (!line || line.startsWith('#')) continue
    const openLeft = line.startsWith('*')
    const openRight = line.endsWith('*')
    const text = line.replace(/^\*+|\*+$/g, '').trim()
    if (!text) continue
    const key = `${openLeft}|${openRight}|${text}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ text, openLeft, openRight })
  }
  return out
}

function collapseSeparators(body: string): string {
  return body
    .split(GAP + SEP + GAP).join(SEP)
    .split(GAP + SEP).join(SEP)
    .split(SEP + GAP).join(SEP)
}

function compile(words: string[], o: Resolved, openLeft: boolean, openRight: boolean): string {
  const root = newNode()
  for (const w of words) insert(root, toUnits(w, o).map((u) => toAtom(u, o)))
  const body = collapseSeparators(serialize(root, o.gap ? GAP : ''))
  const guard = o.leet && words.some((w) => LEET[w[0]]) ? DIGIT_GUARD : ''
  return (openLeft ? '' : LEFT) + guard + body + (openRight ? '' : RIGHT)
}

function chunk(
  words: string[],
  o: Resolved,
  openLeft: boolean,
  openRight: boolean,
  skipped: string[],
): Array<{ pattern: string; words: string[] }> {
  const out: Array<{ pattern: string; words: string[] }> = []
  let cur: string[] = []
  for (const w of words) {
    const next = [...cur, w]
    if (compile(next, o, openLeft, openRight).length <= o.maxLength) {
      cur = next
      continue
    }
    if (cur.length) out.push({ pattern: compile(cur, o, openLeft, openRight), words: cur })
    cur = []
    if (compile([w], o, openLeft, openRight).length <= o.maxLength) cur = [w]
    else skipped.push(w)
  }
  if (cur.length) out.push({ pattern: compile(cur, o, openLeft, openRight), words: cur })
  return out
}

export function buildPatterns(raw: string, opts: BuildOptions = {}): BuildResult {
  const o: Resolved = {
    leet: opts.leet ?? false,
    gap: opts.gap ?? false,
    repeat: opts.repeat ?? 0,
    boundaries: opts.boundaries ?? true,
    maxLength: opts.maxLength ?? 280,
  }
  const groups = new Map<string, string[]>()
  const unsafe: string[] = []
  for (const t of parseTerms(raw)) {
    if (isUnsafe(t.text, o)) {
      unsafe.push(t.text)
      continue
    }
    const left = t.openLeft || !o.boundaries
    const right = t.openRight || !o.boundaries
    const key = `${left ? 1 : 0}${right ? 1 : 0}`
    const list = groups.get(key) ?? []
    list.push(t.text)
    groups.set(key, list)
  }
  const entries: BuildResult['entries'] = []
  const skipped: string[] = []
  for (const [key, words] of groups) {
    words.sort()
    const left = key[0] === '1'
    const right = key[1] === '1'
    for (const c of chunk(words, o, left, right, skipped)) {
      entries.push({ pattern: c.pattern, terms: c.words.map((w) => `${left ? '*' : ''}${w}${right ? '*' : ''}`) })
    }
  }
  return { patterns: entries.map((e) => e.pattern), skipped, unsafe, entries }
}