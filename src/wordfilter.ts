import { buildPatterns, parseTerms, type BuildOptions } from './wordlist-regex.js'

export type WordFilterRow = { id: number; pattern: string; flags: string; label: string }
export type CompiledWordFilter = { id: number; label: string; regex: RegExp }

const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\u{e0000}-\u{e007f}]/gu

// cyrillic and greek letters that render like latin ones, upper and lower case kept as they are
const FOLD_FROM =
  '\u0430\u0435\u043e\u0440\u0441\u0445\u0443\u043a\u043c\u0442\u043d\u0432\u0456\u0455\u0458' +
  '\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0425\u0423\u0406\u0405\u0408' +
  '\u03bf\u03b1\u03bd\u03c1\u03b9\u039f\u0391\u0399'
const FOLD_TO = 'aeopcxykmthbisj' + 'ABEKMHOPCTXYISJ' + 'oavpiOAI'
const FOLD = new Map<string, string>([...FOLD_FROM].map((c, i) => [c, FOLD_TO[i]] as [string, string]))

export function normalizeForFilter(text: string): string {
  let out = ''
  for (const ch of text.normalize('NFKC').replace(INVISIBLE, '').normalize('NFD').replace(/\p{M}/gu, '')) {
    out += FOLD.get(ch) ?? ch
  }
  return out
}

export function compileWordFilters(
  rows: WordFilterRow[],
  onSkip: (row: WordFilterRow, err: Error) => void = () => {},
): CompiledWordFilter[] {
  const out: CompiledWordFilter[] = []
  for (const row of rows) {
    try {
      out.push({ id: row.id, label: row.label, regex: new RegExp(row.pattern, row.flags) })
    } catch (err) {
      onSkip(row, err as Error)
    }
  }
  return out
}

// the raw text is always tested first, so normalizing can only add matches, never remove one
export function matchingFilters(filters: CompiledWordFilter[], content: string): CompiledWordFilter[] {
  const normalized = normalizeForFilter(content)
  const texts = normalized === content ? [content] : [content, normalized]
  return filters.filter((f) =>
    texts.some((text) => {
      // g and y are rejected at validation time; resetting keeps a stray one from alternating results
      f.regex.lastIndex = 0
      return f.regex.test(text)
    }),
  )
}

export type WordSourceOptions = { leet: boolean; gap: boolean; repeat: number; boundaries: boolean }

// the words a stored pattern was built from, so they can be listed and removed one at a time
export type WordSource = { terms: string[]; opts: WordSourceOptions }

export type WordAddPlan = {
  patterns: string[]
  entries: Array<{ pattern: string; source: WordSource }>
  skipped: string[]
  unsafe: string[]
  termCount: number
  duplicates: number
}

// timeoutAfter 0 turns the timeout off and leaves only the warning
export type WordFilterEscalation = { timeoutAfter: number; windowMs: number; timeoutMs: number; maxDms: number }

export const WORD_FILTER_ESCALATION: WordFilterEscalation = {
  timeoutAfter: 3,
  windowMs: 24 * 60 * 60_000,
  timeoutMs: 10 * 60_000,
  maxDms: 3,
}

export const WORD_FILTER_WARN_PREFIX = 'Word filter'

// every pattern runs against every message, so a guild's list is capped to keep the per-message cost bounded
export const MAX_WORD_FILTERS = 200

export const wordFilterWarnReason = (f: { id: number; label: string }) =>
  `${WORD_FILTER_WARN_PREFIX}: banned word (filter #${f.id}, ${f.label})`

export function shouldTimeout(strikes: number, cfg: WordFilterEscalation = WORD_FILTER_ESCALATION): boolean {
  return cfg.timeoutAfter > 0 && strikes >= cfg.timeoutAfter
}

// a user the bot cannot time out would otherwise get a DM for every single message
export function shouldDm(strikes: number, timedOut: boolean, cfg: WordFilterEscalation = WORD_FILTER_ESCALATION): boolean {
  return timedOut || strikes <= Math.max(cfg.timeoutAfter, cfg.maxDms)
}

// comma or newline separated words in, optimized patterns out; terms are normalized the same way
// message text is, and patterns already stored for the guild are left out
export function planWordAdd(raw: string, opts: BuildOptions = {}, existing: Iterable<string> = []): WordAddPlan {
  const normalized = normalizeForFilter(raw)
  const built = buildPatterns(normalized, opts)
  const have = new Set(existing)
  const resolved: WordSourceOptions = {
    leet: opts.leet ?? false,
    gap: opts.gap ?? false,
    repeat: opts.repeat ?? 0,
    boundaries: opts.boundaries ?? true,
  }
  const entries = built.entries
    .filter((e) => !have.has(e.pattern))
    .map((e) => ({ pattern: e.pattern, source: { terms: e.terms, opts: resolved } }))
  return {
    patterns: entries.map((e) => e.pattern),
    entries,
    skipped: built.skipped,
    unsafe: built.unsafe,
    termCount: parseTerms(normalized).length,
    duplicates: built.entries.length - entries.length,
  }
}

export function parseWordSource(json: string | null | undefined): WordSource | null {
  if (!json) return null
  try {
    const v = JSON.parse(json)
    if (!Array.isArray(v?.terms) || v.terms.length === 0 || !v.terms.every((t: unknown) => typeof t === 'string')) return null
    const o = v.opts ?? {}
    const repeat = Number.isInteger(o.repeat) ? Math.min(5, Math.max(0, o.repeat)) : 0
    return { terms: v.terms, opts: { leet: !!o.leet, gap: !!o.gap, repeat, boundaries: o.boundaries !== false } }
  } catch {
    return null
  }
}

const bare = (term: string) => term.replace(/^\*+|\*+$/g, '')

export type StoredFilter = { id: number; label: string; pattern: string; flags: string; source: string | null }

export function describeFilterRow(row: Pick<StoredFilter, 'id' | 'label' | 'pattern' | 'source'>): string {
  const source = parseWordSource(row.source)
  if (!source) {
    return `**#${row.id}** ${row.label} - raw regex \`${row.pattern.slice(0, 60)}\`${row.pattern.length > 60 ? ' (cut short)' : ''}`
  }
  let shown = ''
  let count = 0
  for (const term of source.terms) {
    const next = shown ? `${shown}, ${term}` : term
    if (next.length > 300) break
    shown = next
    count++
  }
  const more = source.terms.length - count
  const total = source.terms.length
  return `**#${row.id}** ${row.label} (${total} word${total === 1 ? '' : 's'}): ${shown}${more > 0 ? ` and ${more} more` : ''}`
}

// whole lines per page, so a long list is never cut in the middle of a filter
export function paginateLines(lines: string[], maxChars = 3800): string[][] {
  const pages: string[][] = []
  let current: string[] = []
  let size = 0
  for (const line of lines) {
    if (current.length && size + line.length + 1 > maxChars) {
      pages.push(current)
      current = []
      size = 0
    }
    current.push(line)
    size += line.length + 1
  }
  if (current.length) pages.push(current)
  return pages
}

export type RemovalPlan = {
  updates: Array<{ id: number; pattern: string; source: WordSource }>
  inserts: Array<{ label: string; pattern: string; source: WordSource }>
  deletes: number[]
  removed: string[]
  notFound: string[]
  untracked: number
}

// takes the named words out of the filters that were built from them, rebuilding each pattern from what is left
export function planWordRemoval(rows: StoredFilter[], raw: string): RemovalPlan {
  const wanted = new Set(parseTerms(normalizeForFilter(raw)).map((t) => t.text))
  const plan: RemovalPlan = { updates: [], inserts: [], deletes: [], removed: [], notFound: [], untracked: 0 }
  const found = new Set<string>()

  for (const row of rows) {
    const source = parseWordSource(row.source)
    if (!source) {
      plan.untracked++
      continue
    }
    const hit = source.terms.filter((t) => wanted.has(bare(t)))
    if (hit.length === 0) continue
    for (const t of hit) found.add(bare(t))

    const remaining = source.terms.filter((t) => !wanted.has(bare(t)))
    const [first, ...rest] = remaining.length ? buildPatterns(remaining.join(','), source.opts).entries : []
    if (!first) {
      plan.deletes.push(row.id)
      continue
    }
    plan.updates.push({ id: row.id, pattern: first.pattern, source: { terms: first.terms, opts: source.opts } })
    for (const extra of rest) {
      plan.inserts.push({ label: row.label, pattern: extra.pattern, source: { terms: extra.terms, opts: source.opts } })
    }
  }

  plan.removed = [...found]
  plan.notFound = [...wanted].filter((w) => !found.has(w))
  return plan
}

// the removed words that the filters left behind still catch, because a filter also matches leet
// spellings and separators, a one-word part of a two-word entry, or a wildcard word inside them
export function wordsStillCaught(rows: StoredFilter[], plan: RemovalPlan): string[] {
  const changed = new Set([...plan.updates.map((u) => u.id), ...plan.deletes])
  const remaining = [
    ...rows.filter((r) => !changed.has(r.id)).map((r) => ({ id: r.id, pattern: r.pattern, flags: r.flags, label: r.label })),
    ...plan.updates.map((u) => ({ id: u.id, pattern: u.pattern, flags: 'i', label: '' })),
    ...plan.inserts.map((ins, i) => ({ id: -(i + 1), pattern: ins.pattern, flags: 'i', label: ins.label })),
  ]
  const compiled = compileWordFilters(remaining)
  return plan.removed.filter((word) => matchingFilters(compiled, word).length > 0)
}
