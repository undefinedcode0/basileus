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

function toAtom(ch: string, o: Resolved): string {
  if (ch === ' ' || ch === '-') return SEP
  const alts = o.leet && LEET[ch] ? ch + LEET[ch] : ch
  let a = alts.length > 1 ? `[${[...alts].map(escapeClassChar).join('')}]` : escapeLiteral(ch)
  if (o.repeat > 1) a += `{1,${o.repeat}}`
  return a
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
  for (const w of words) insert(root, [...w].map((c) => toAtom(c, o)))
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
  for (const t of parseTerms(raw)) {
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
  return { patterns: entries.map((e) => e.pattern), skipped, entries }
}