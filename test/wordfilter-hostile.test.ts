import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { initDb } from '../src/db.js'
import { decompilePattern } from '../src/wordlist-decompile.js'
import { buildPatterns } from '../src/wordlist-regex.js'

const matches = (word: string, opts: Parameters<typeof buildPatterns>[1], text: string) =>
  buildPatterns(word, opts).patterns.some((p) => new RegExp(p, 'i').test(text))

const WORDS = [
  'a'.repeat(15),
  'a'.repeat(15) + 'b',
  'li'.repeat(7),
  'lilxlilxlilxlilxlil',
  'lil',
  'iiilllx',
  'a a a a a a a a',
  'a - - - - - - b',
  'a._._._._._b',
  '@a@a@a',
  'lil, lilx, ill, iiilllx, aab, ab',
]

const INPUTS = [
  ...['1', 'a', 'l', 'i', ' ', '.', '@'].map((c) => c.repeat(2000) + '!'),
  '111111111x'.repeat(200) + '!',
  'a '.repeat(1000) + '!',
  'a.'.repeat(1000) + '!',
]

test('no option combination builds a pattern that hangs on hostile input', () => {
  const ctx = vm.createContext({})
  const run = new vm.Script('re.test(text)')
  for (const word of WORDS) {
    for (const leet of [false, true]) {
      for (const gap of [false, true]) {
        for (const repeat of [0, 2, 5]) {
          for (const boundaries of [false, true]) {
            const opts = { leet, gap, repeat, boundaries }
            for (const p of buildPatterns(word, opts).patterns) {
              ctx.re = new RegExp(p, 'i')
              for (const text of INPUTS) {
                ctx.text = text
                assert.doesNotThrow(() => run.runInContext(ctx, { timeout: 1000 }), `${word} ${JSON.stringify(opts)} ${p}`)
              }
            }
          }
        }
      }
    }
  }
})

test('words with several overlapping links are reported as unsafe, only under repeat', () => {
  const opts = { leet: true, repeat: 3 }
  for (const word of ['lilith', 'lilxlil', 'a a a a', '@a@a', 'iiiilx']) {
    assert.deepEqual(buildPatterns(word, opts).unsafe, [word])
    assert.deepEqual(buildPatterns(word, { leet: true }).unsafe, [], word)
  }
  for (const word of ['kill', 'lil', 'hello', 'a b', 'bookkeeper']) assert.deepEqual(buildPatterns(word, opts).unsafe, [], word)
})

test('a word made only of separators is refused instead of matching everything', () => {
  assert.deepEqual(buildPatterns('-').unsafe, ['-'])
  assert.deepEqual(buildPatterns('...', { gap: true }).patterns, [])
})

test('collapsed letter runs keep the same repeat limits', () => {
  const opts = { repeat: 3 }
  assert.ok(matches('hello', opts, 'hello'))
  assert.ok(matches('hello', opts, 'heeello'))
  assert.ok(matches('hello', opts, 'he' + 'l'.repeat(6) + 'o'))
  assert.ok(!matches('hello', opts, 'he' + 'l'.repeat(7) + 'o'))
  assert.ok(!matches('hello', opts, 'helo'))
})

test('collapsed runs still allow gaps between letters', () => {
  const opts = { repeat: 2, gap: true }
  for (const text of ['aab', 'a.a.b', 'a a b', 'aaaab']) assert.ok(matches('aab', opts, text), text)
  for (const text of ['ab', 'aaaaab']) assert.ok(!matches('aab', opts, text), text)
})

test('collapsed runs decompile back to their words', () => {
  for (const opts of [{ repeat: 3 }, { repeat: 5, gap: true }, { repeat: 2, leet: true, gap: true }]) {
    const [entry] = buildPatterns('hello, balloon', opts).entries
    assert.deepEqual(decompilePattern(entry.pattern)!.terms, ['balloon', 'hello'])
  }
})

test('the upgrade rebuilds stored patterns, drops unsafe words and leaves raw regex alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-hostile-'))
  const file = path.join(dir, 'a.sqlite')
  const opts = { leet: true, gap: false, repeat: 3, boundaries: true }
  const first = initDb(file)
  const add = (pattern: string, terms: string[] | null) =>
    first.insertWordFilter({
      guild_id: 'g1',
      pattern,
      flags: 'i',
      label: 'l',
      added_by: 'u',
      source: terms ? JSON.stringify({ terms, opts }) : null,
      created_at_ms: 1,
    })
  const stale = add('old', ['aaaa'])
  add('old', ['lilith'])
  const mixed = add('old', ['heck', 'lilith'])
  const raw = add('foo|bar', null)
  first.db.pragma('user_version = 12')
  first.db.close()

  const d = initDb(file)
  const rows = d.listWordFiltersForGuild.all('g1') as Array<{ id: number; pattern: string; source: string | null }>
  assert.deepEqual(rows.map((r) => r.id), [stale, mixed, raw])
  assert.equal(rows[0].pattern, buildPatterns('aaaa', opts).patterns[0])
  assert.equal(rows[1].pattern, buildPatterns('heck', opts).patterns[0])
  assert.deepEqual(JSON.parse(rows[1].source!).terms, ['heck'])
  assert.equal(rows[2].pattern, 'foo|bar')
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
