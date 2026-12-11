import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPatterns } from '../src/wordlist-regex.js'
import { compileWordFilters, matchingFilters, normalizeForFilter, planWordAdd } from '../src/wordfilter.js'

const toRows = (patterns: string[], flags = 'i') => patterns.map((pattern, i) => ({ id: i + 1, pattern, flags, label: `p${i + 1}` }))

const filters = compileWordFilters(toRows(buildPatterns('frobnicate', { leet: true, gap: true, repeat: 3 }).patterns))
const hits = (text: string) => matchingFilters(filters, text).length > 0

test('plain, spaced and leet spellings still match', () => {
  for (const text of ['frobnicate', 'you frobnicate', 'FROBNICATE', 'fr0bn1cat3', 'f r o b n i c a t e']) {
    assert.ok(hits(text), text)
  }
})

test('invisible characters inside a word do not hide it', () => {
  for (const text of ['fro\u200bbnicate', 'fro\u00adbnicate', 'fro\u2060bnicate', 'fro\u202ebnicate', 'fro\u{e0041}bnicate']) {
    assert.ok(hits(text), JSON.stringify(text))
  }
})

test('fullwidth letters and combining marks do not hide a word', () => {
  assert.ok(hits('\uff46\uff52\uff4f\uff42\uff4e\uff49\uff43\uff41\uff54\uff45'))
  assert.ok(hits('fro\u0336bnicate'))
  assert.ok(hits('fro\u0301bnicate'))
})

test('cyrillic and greek lookalikes do not hide a word', () => {
  assert.ok(hits('fr\u043ebnicate'))
  assert.ok(hits('fr\u03bfbnicate'))
  assert.ok(hits('FR\u041eBNICATE'))
  assert.ok(hits('fr\u043ebn\u0456c\u0430te'))
})

test('text that does not contain the term is left alone', () => {
  for (const text of ['frobnic', 'a perfectly normal message', 'caf\u00e9 au lait', '\u043f\u0440\u0438\u0432\u0435\u0442 \u043c\u0438\u0440']) {
    assert.equal(hits(text), false, text)
  }
})

test('normalizeForFilter leaves plain ascii exactly as it was, case included', () => {
  assert.equal(normalizeForFilter('Hello, World! 123 @#$'), 'Hello, World! 123 @#$')
})

test('normalizeForFilter strips accents and folds lookalikes', () => {
  assert.equal(normalizeForFilter('Caf\u00e9'), 'Cafe')
  assert.equal(normalizeForFilter('\u0430\u0435\u043e\u0440\u0441\u0445'), 'aeopcx')
  assert.equal(normalizeForFilter('\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0425'), 'ABEKMHOPCTX')
  assert.equal(normalizeForFilter('\u0456\u0455\u0458\u043a'), 'isjk')
})

test('a case-sensitive filter stays case-sensitive', () => {
  const strict = compileWordFilters(toRows(['Foo'], ''))
  assert.equal(matchingFilters(strict, 'Foo').length, 1)
  assert.equal(matchingFilters(strict, 'foo').length, 0)
})

test('matchingFilters returns every matching filter, in order', () => {
  const several = compileWordFilters(toRows(['alpha', 'zzz', 'beta']))
  assert.deepEqual(matchingFilters(several, 'alpha and beta').map((f) => f.id), [1, 3])
})

test('a filter that somehow carries the g flag still gives the same answer every time', () => {
  const sticky = compileWordFilters([{ id: 1, pattern: 'bad', flags: 'g', label: 'x' }])
  for (let i = 0; i < 4; i++) assert.equal(matchingFilters(sticky, 'so bad').length, 1)
})

test('compileWordFilters skips a row that will not compile and reports it', () => {
  const skipped: number[] = []
  const compiled = compileWordFilters(
    [
      { id: 1, pattern: '(unclosed', flags: 'i', label: 'broken' },
      { id: 2, pattern: 'fine', flags: 'i', label: 'ok' },
      { id: 3, pattern: 'x', flags: 'q', label: 'bad flag' },
    ],
    (row) => skipped.push(row.id),
  )
  assert.deepEqual(compiled.map((f) => f.id), [2])
  assert.deepEqual(skipped, [1, 3])
})

const compileAll = (patterns: string[]) => compileWordFilters(toRows(patterns))
const found = (patterns: string[], text: string) => matchingFilters(compileAll(patterns), text).length > 0

test('planWordAdd turns comma separated words into patterns that match each of them', () => {
  const plan = planWordAdd('alpha, bravo ,charlie', { leet: true })
  assert.equal(plan.termCount, 3)
  for (const text of ['alpha', 'brav0', 'you bravo', 'CHARLIE', 'charl13']) assert.ok(found(plan.patterns, text), text)
  assert.equal(found(plan.patterns, 'delta'), false)
})

test('planWordAdd accepts newlines too and counts a repeated word once', () => {
  assert.equal(planWordAdd('alpha,\nbravo,alpha').termCount, 2)
})

test('planWordAdd honors wildcards and keeps word boundaries on by default', () => {
  const { patterns } = planWordAdd('*zulu*, yankee')
  assert.ok(found(patterns, 'xxzuluxx'))
  assert.ok(found(patterns, 'a yankee b'))
  assert.equal(found(patterns, 'xxyankeexx'), false)
})

test('planWordAdd normalizes lookalike characters pasted into the words themselves', () => {
  assert.ok(found(planWordAdd('fr\u043ebnicate').patterns, 'frobnicate'))
  assert.ok(found(planWordAdd('\uff46\uff52\uff4f\uff42').patterns, 'frob'))
})

test('planWordAdd leaves out patterns that already exist and says how many', () => {
  const first = planWordAdd('alpha, bravo')
  const again = planWordAdd('alpha, bravo', {}, first.patterns)
  assert.deepEqual(again.patterns, [])
  assert.equal(again.duplicates, first.patterns.length)
  assert.equal(again.termCount, 2)
})

test('planWordAdd reports a word that cannot fit in one pattern and still converts the rest', () => {
  const plan = planWordAdd('abcdefghijklmnopqrstuvwxyz, okay', { gap: true, repeat: 5 })
  assert.equal(plan.termCount, 2)
  assert.deepEqual(plan.skipped, ['abcdefghijklmnopqrstuvwxyz'])
  assert.ok(found(plan.patterns, 'okay'))
})

test('planWordAdd gives nothing for input with no words in it', () => {
  const plan = planWordAdd(' , ,\n')
  assert.equal(plan.termCount, 0)
  assert.deepEqual(plan.patterns, [])
})
