import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateRegexSafety } from '../src/regex-safety.js'
import { buildPatterns } from '../src/wordlist-regex.js'

test('a simple, safe pattern passes validation', async () => {
  const result = await validateRegexSafety('badword', 'i')
  assert.equal(result.safe, true)
})

const fake = new URL('./fixtures/regex-worker-fake.mjs', import.meta.url)

test('a worker that is slow to start is not mistaken for a slow pattern', async () => {
  // the stress-test budget is 100ms but the worker takes 300ms to come up: the clock must start at "ready"
  const result = await validateRegexSafety('slow-start', 'i', { workerPath: fake, validationTimeoutMs: 100, startupTimeoutMs: 3000 })
  assert.equal(result.safe, true)
})

test('a worker that hangs after reporting ready is rejected as catastrophic once the stress budget runs out', async () => {
  const started = Date.now()
  const result = await validateRegexSafety('hangs-after-ready', 'i', { workerPath: fake, validationTimeoutMs: 150, startupTimeoutMs: 3000 })
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /catastrophic backtracking/i)
  assert.ok(Date.now() - started < 2000)
})

test('a worker that never starts is reported as a startup problem, not a bad pattern', async () => {
  const result = await validateRegexSafety('never-ready', 'i', { workerPath: fake, validationTimeoutMs: 100, startupTimeoutMs: 250 })
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /did not start/i)
})

test('a crashing worker is reported as a crash', async () => {
  const result = await validateRegexSafety('crash', 'i', { workerPath: fake, startupTimeoutMs: 3000 })
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /crashed/i)
})

test('invalid regex syntax is rejected with a clear reason', async () => {
  const result = await validateRegexSafety('(unclosed', 'i')
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /invalid regex syntax/i)
})

test('an overly long pattern is rejected before ever being compiled or tested', async () => {
  const result = await validateRegexSafety('a'.repeat(500), 'i')
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /too long/i)
})

test('the g flag is rejected (would make live-matching stateful and wrong)', async () => {
  const result = await validateRegexSafety('badword', 'gi')
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /flag "g" isn't allowed/i)
})

test('the y (sticky) flag is rejected for the same reason', async () => {
  const result = await validateRegexSafety('badword', 'y')
  assert.equal(result.safe, false)
})

test('a classic catastrophic-backtracking pattern is caught and rejected', async () => {
  const result = await validateRegexSafety('^(a+)+$', '')
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /catastrophic backtracking|redos/i)
})

test('another classic ReDoS shape (ambiguous alternation) is also caught', async () => {
  const result = await validateRegexSafety('^(a|a)+$', '')
  assert.equal(result.safe, false)
})

test('a legitimately complex but SAFE pattern is not a false positive', async () => {
  // reasonably complex, used in real slur/evasion filters, but linear-time safe
  const result = await validateRegexSafety('\\b(b[a4@]+d[\\s_-]*w[o0]rd)\\b', 'iu')
  assert.equal(result.safe, true)
})

test('validation completes quickly for a safe pattern (does not just always hit the timeout)', async () => {
  const start = Date.now()
  const result = await validateRegexSafety('hello world', 'i')
  const elapsed = Date.now() - start
  assert.equal(result.safe, true)
  // well under the real 600ms timeout - confirms this resolved on its own
  // rather than just waiting out the full timeout and happening to pass
  assert.ok(elapsed < 500, `expected a safe pattern to resolve well under the timeout, took ${elapsed}ms`)
})

test('catastrophic backtracking on a letter other than a, b or x is caught', async () => {
  const result = await validateRegexSafety('(q+)+z', 'i')
  assert.equal(result.safe, false)
  if (!result.safe) assert.match(result.reason, /catastrophic backtracking|redos/i)
})

test('catastrophic shapes built on word and whitespace classes are caught', async () => {
  for (const source of ['(\\w+\\s?)+$', '(\\s+\\s+)+x']) {
    const result = await validateRegexSafety(source, 'i')
    assert.equal(result.safe, false, source)
  }
})

test('patterns produced by the wordlist builder still validate as safe', async () => {
  const { patterns } = buildPatterns('alpha\nbravo charlie\n*delta*\nquebec-zulu', { leet: true, gap: true, repeat: 3 })
  assert.ok(patterns.length > 0)
  for (const pattern of patterns) {
    const result = await validateRegexSafety(pattern, 'i')
    assert.equal(result.safe, true, pattern)
  }
})
