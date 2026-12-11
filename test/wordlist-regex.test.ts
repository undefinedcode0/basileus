import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPatterns, parseTerms } from '../src/wordlist-regex.js'
import { validateRegexSafety } from '../src/regex-safety.js'

const matchesAny = (patterns: string[], text: string) => patterns.some((p) => new RegExp(p, 'i').test(text))

test('parseTerms: splits lines and commas, drops comments, blanks and duplicates', () => {
  const terms = parseTerms('Heck, darn\n# comment\n\nheck\n  frick  ')
  assert.deepEqual(terms.map((t) => t.text), ['heck', 'darn', 'frick'])
})

test('parseTerms: wildcards open the matching side', () => {
  const [a, b, c] = parseTerms('*heck\ndarn*\n*frick*')
  assert.deepEqual([a.openLeft, a.openRight], [true, false])
  assert.deepEqual([b.openLeft, b.openRight], [false, true])
  assert.deepEqual([c.openLeft, c.openRight], [true, true])
})

test('every listed word matches, case insensitive', () => {
  const words = ['heck', 'hecks', 'darn', 'darnit', 'frick', 'frack', 'fiddlesticks']
  const { patterns } = buildPatterns(words.join('\n'))
  for (const w of words) assert.ok(matchesAny(patterns, w), w)
  assert.ok(matchesAny(patterns, 'what the HECK'))
})

test('boundaries stop matches inside longer words', () => {
  const { patterns } = buildPatterns('heck')
  assert.equal(matchesAny(patterns, 'checkmate'), false)
  assert.equal(matchesAny(patterns, 'sheckel'), false)
  assert.equal(matchesAny(patterns, 'oh heck!'), true)
})

test('no boundaries matches substrings', () => {
  const { patterns } = buildPatterns('heck', { boundaries: false })
  assert.equal(matchesAny(patterns, 'sheckel'), true)
})

test('wildcards only relax the starred side', () => {
  const { patterns } = buildPatterns('heck*')
  assert.equal(matchesAny(patterns, 'heckler'), true)
  assert.equal(matchesAny(patterns, 'sheckel'), false)
})

test('leet option catches substitutions, default does not', () => {
  const plain = buildPatterns('tessellate')
  const leet = buildPatterns('tessellate', { leet: true })
  assert.equal(matchesAny(plain.patterns, '7e55e114te'), false)
  assert.equal(matchesAny(leet.patterns, '7e$$3l1@7e'), true)
  assert.equal(matchesAny(leet.patterns, 'tessellate'), true)
})

test('gap option catches separators between letters', () => {
  const plain = buildPatterns('heck')
  const gap = buildPatterns('heck', { gap: true })
  assert.equal(matchesAny(plain.patterns, 'h.e.c.k'), false)
  assert.equal(matchesAny(gap.patterns, 'h.e.c.k'), true)
  assert.equal(matchesAny(gap.patterns, 'h e c k'), true)
})

test('repeat option catches stretched letters', () => {
  const rep = buildPatterns('heck', { repeat: 3 })
  assert.equal(matchesAny(rep.patterns, 'heeeck'), true)
  assert.equal(matchesAny(buildPatterns('heck').patterns, 'heeeck'), false)
})

test('large lists split into patterns under the length cap and still match every word', async () => {
  const words: string[] = []
  const letters = 'bcdfghjklmnpqrstvwxz'
  for (const a of letters) for (const b of 'aeiou') for (const c of letters) words.push(`${a}${b}${c}${b}x`)
  const { patterns, skipped } = buildPatterns(words.join('\n'), { leet: true, gap: true })
  assert.equal(skipped.length, 0)
  assert.ok(patterns.length > 1)
  for (const p of patterns) assert.ok(p.length <= 280, `pattern length ${p.length}`)
  const compiled = patterns.map((p) => new RegExp(p, 'i'))
  for (const w of words) assert.ok(compiled.some((r) => r.test(w)), w)
  for (const p of patterns.slice(0, 3)) {
    const r = await validateRegexSafety(p, 'i')
    assert.equal(r.safe, true)
  }
})

test('a single term too long for one pattern is skipped and reported', () => {
  const long = 'a'.repeat(400)
  const { patterns, skipped } = buildPatterns(`heck\n${long}`)
  assert.deepEqual(skipped, [long])
  assert.equal(patterns.length, 1)
})

test('output passes the bot own safety check under every option', async () => {
  const { patterns } = buildPatterns('heck\ndarn\nfrick\nfrack', { leet: true, gap: true, repeat: 3 })
  for (const p of patterns) {
    const r = await validateRegexSafety(p, 'i')
    assert.equal(r.safe, true, p)
  }
})

test('output compiles under the u flag too', () => {
  const { patterns } = buildPatterns('he.ck\nda-rn\nfr+ick', { leet: true, gap: true })
  for (const p of patterns) assert.doesNotThrow(() => new RegExp(p, 'iu'))
})

test('regex metacharacters in terms are matched literally', () => {
  const { patterns } = buildPatterns('he.ck', { boundaries: false })
  assert.equal(matchesAny(patterns, 'he.ck'), true)
  assert.equal(matchesAny(patterns, 'heXck'), false)
})

test('leet terms do not match plain numbers, prices or times', () => {
  const { patterns } = buildPatterns('stasis\nsilo', { leet: true, gap: true })
  for (const s of ['574515', '5 7 4 5 1 5', 'order 5.7.4.5.1.5 shipped', '5110', 'call 5110 now', 'it costs $110!', '$110', 'paid $110, thanks']) {
    assert.equal(matchesAny(patterns, s), false, s)
  }
})

test('leet terms still match real evasion that contains letters or symbols', () => {
  const { patterns } = buildPatterns('stasis\nsilo', { leet: true, gap: true })
  for (const s of ['stasis', '$7@515', 's7a5is', '$1l0', '51l0', 'S.T.A.S.I.S']) {
    assert.equal(matchesAny(patterns, s), true, s)
  }
})

test('digit guard is only added to chunks that can start with a leet character', () => {
  const withGuard = buildPatterns('stasis', { leet: true }).patterns[0]
  const without = buildPatterns('bucket', { leet: true }).patterns[0]
  assert.ok(withGuard.includes('\\d$'))
  assert.ok(!without.includes('\\d$'))
  assert.ok(!buildPatterns('stasis').patterns[0].includes('\\d$'))
})

test('hyphens and spaces in a term match with or without a separator', () => {
  const { patterns } = buildPatterns('ab-cd\nef gh')
  for (const s of ['ab-cd', 'abcd', 'ab cd', 'ab.cd', 'ef gh', 'efgh', 'ef-gh']) {
    assert.equal(matchesAny(patterns, s), true, s)
  }
})

test('separator atoms do not stack redundant gap quantifiers', () => {
  const { patterns } = buildPatterns('ab-cd', { gap: true })
  assert.ok(!patterns[0].includes('{0,2}[\\s._-]{0,3}'))
  assert.ok(!patterns[0].includes('{0,3}[\\s._-]{0,2}'))
})