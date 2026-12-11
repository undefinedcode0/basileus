import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ownerIds, isOwner } from '../src/owner.js'
import { buildPatterns, DIGIT_GUARD, OLD_DIGIT_GUARD } from '../src/wordlist-regex.js'

const ID_A = '123456789012345678'
const ID_B = '987654321098765432'

function withOwners<T>(value: string | undefined, fn: () => T): T {
  const prev = process.env.OWNER_IDS
  if (value === undefined) delete process.env.OWNER_IDS
  else process.env.OWNER_IDS = value
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.OWNER_IDS
    else process.env.OWNER_IDS = prev
  }
}

test('nobody is an owner unless OWNER_IDS names them', () => {
  assert.equal(withOwners(undefined, () => isOwner(ID_A)), false)
  assert.equal(withOwners('', () => isOwner(ID_A)), false)
})

test('OWNER_IDS takes ids separated by commas or spaces and ignores junk', () => {
  const ids = withOwners(` ${ID_A}, ${ID_B} nope 12 `, () => [...ownerIds()])
  assert.deepEqual(ids.sort(), [ID_A, ID_B].sort())
})

test('the bounded digit guard replaced the unbounded one', () => {
  assert.notEqual(DIGIT_GUARD, OLD_DIGIT_GUARD)
  assert.ok(!DIGIT_GUARD.includes('*'))
  const { patterns } = buildPatterns('stasis\nsilo\nsilly\nelite', { leet: true, gap: true })
  assert.ok(patterns.every((p) => !p.includes(OLD_DIGIT_GUARD)))
})

test('long runs of digits and separators do not cost quadratic time under leet patterns', () => {
  const { patterns } = buildPatterns('stasis\nsilo\nsilly\nelite\nloose\ntotal', { leet: true, gap: true, repeat: 2 })
  const regexes = patterns.map((p) => new RegExp(p, 'i'))
  const hostile = ['1 '.repeat(2000), '1'.repeat(4000), '$ '.repeat(2000), '5.'.repeat(2000), '0-'.repeat(2000)]
  const start = performance.now()
  for (const r of regexes) for (const s of hostile) r.test(s)
  const ms = performance.now() - start
  assert.ok(ms < 500, `took ${Math.round(ms)}ms`)
})
