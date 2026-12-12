import { DIGIT_GUARD, GAP, LEET, LEFT, RIGHT, buildPatterns } from './wordlist-regex.js'

export type RecoveredSource = {
  terms: string[]
  opts: { leet: boolean; gap: boolean; repeat: number; boundaries: boolean }
}

const MAX_WORDS = 5000

const cross = (a: string[], b: string[]): string[] => {
  const out: string[] = []
  for (const x of a) for (const y of b) out.push(x + y)
  return out
}

function unescapeClass(raw: string): string[] {
  const chars: string[] = []
  for (let i = 0; i < raw.length; i++) chars.push(raw[i] === '\\' ? raw[++i] : raw[i])
  return chars
}

function leetLetter(chars: string[]): string | null {
  const joined = chars.join('')
  for (const [letter, leet] of Object.entries(LEET)) if (joined === letter + leet) return letter
  return null
}

class Reader {
  i = 0
  repeat = 0
  sawGap = false

  constructor(
    private s: string,
    private leet: boolean,
  ) {}

  alt(): string[] {
    let out = this.seq()
    while (this.s[this.i] === '|') {
      this.i++
      out = out.concat(this.seq())
      if (out.length > MAX_WORDS) throw new Error('too many words')
    }
    return out
  }

  private seq(): string[] {
    let acc = ['']
    while (this.i < this.s.length && this.s[this.i] !== '|' && this.s[this.i] !== ')') {
      acc = cross(acc, this.item())
      if (acc.length > MAX_WORDS) throw new Error('too many words')
    }
    return acc
  }

  private item(): string[] {
    const s = this.s
    if (s.startsWith('(?:', this.i)) {
      this.i += 3
      const inner = this.alt()
      if (s[this.i] !== ')') throw new Error('unbalanced group')
      this.i++
      if (s[this.i] === '?') {
        this.i++
        return ['', ...inner]
      }
      return inner
    }
    if (s[this.i] === '[') return this.charClass()
    return this.literal()
  }

  // how many letters the atom stands for: x{n,nR}, or with gap x(?:GAP x){n-1,nR-1}
  private takeRepeat(atom: string): number {
    const run = `(?:${GAP}${atom})`
    const gapped = this.s.startsWith(run + '{', this.i)
    if (gapped) this.i += run.length
    const m = /^\{(\d+),(\d+)\}/.exec(this.s.slice(this.i))
    if (!m) return 1
    this.i += m[0].length
    const extra = gapped ? 1 : 0
    const count = Number(m[1]) + extra
    if (count > 300) throw new Error('run too long')
    if (gapped) this.sawGap = true
    this.repeat = Math.max(this.repeat, Math.floor((Number(m[2]) + extra) / count))
    return count
  }

  private charClass(): string[] {
    const s = this.s
    const start = this.i + 1
    let j = start
    while (j < s.length && s[j] !== ']') j += s[j] === '\\' ? 2 : 1
    if (j >= s.length) throw new Error('unterminated class')
    const raw = s.slice(start, j)
    this.i = j + 1

    if (raw === '\\s._-') {
      const q = /^\{0,([23])\}/.exec(s.slice(this.i))
      if (!q) throw new Error('unexpected separator')
      this.i += q[0].length
      if (q[1] === '2') {
        this.sawGap = true
        return ['']
      }
      return [' ']
    }

    const chars = unescapeClass(raw)
    const count = this.takeRepeat(s.slice(start - 1, this.i))
    const letter = this.leet ? leetLetter(chars) : null
    return (letter ? [letter] : chars).map((c) => c.repeat(count))
  }

  private literal(): string[] {
    const s = this.s
    const c = s[this.i]
    if ('()|?*+^${}'.includes(c) || c === ']') throw new Error(`unexpected ${c}`)
    const from = this.i
    this.i += c === '\\' ? 2 : 1
    const ch = c === '\\' ? s[this.i - 1] : c
    return [ch.repeat(this.takeRepeat(s.slice(from, this.i)))]
  }
}

// reverses a pattern made by buildPatterns back into its words and options. the answer is only
// returned when rebuilding it gives exactly the same pattern, so a wrong guess can never slip through
export function decompilePattern(pattern: string): RecoveredSource | null {
  let body = pattern
  const closedLeft = body.startsWith(LEFT)
  if (closedLeft) body = body.slice(LEFT.length)
  const guarded = body.startsWith(DIGIT_GUARD)
  if (guarded) body = body.slice(DIGIT_GUARD.length)
  const closedRight = body.endsWith(RIGHT)
  if (closedRight) body = body.slice(0, -RIGHT.length)

  for (const leet of guarded ? [true, false] : [false, true]) {
    try {
      const reader = new Reader(body, leet)
      const words = [...new Set(reader.alt())].filter((w) => w.length > 0).sort()
      if (reader.i !== body.length || words.length === 0) continue
      const terms = words.map((w) => `${closedLeft ? '' : '*'}${w}${closedRight ? '' : '*'}`)
      const opts = { leet, gap: reader.sawGap, repeat: reader.repeat, boundaries: true }
      const rebuilt = buildPatterns(terms.join(','), opts)
      if (rebuilt.entries.length === 1 && rebuilt.entries[0].pattern === pattern) {
        return { terms: rebuilt.entries[0].terms, opts }
      }
    } catch {
      continue
    }
  }
  return null
}
