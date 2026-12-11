import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { initDb } from '../src/db.js'
import { decompilePattern } from '../src/wordlist-decompile.js'
import { buildPatterns } from '../src/wordlist-regex.js'
import { compileWordFilters, describeFilterRow, matchingFilters, parseWordSource, planWordRemoval, type StoredFilter } from '../src/wordfilter.js'

const rebuild = (r: NonNullable<ReturnType<typeof decompilePattern>>) => buildPatterns(r.terms.join(','), r.opts).patterns

test('a pattern built with the bot\'s usual options gives its words back', () => {
  const built = buildPatterns('alpha, bravo', { leet: true, gap: true })
  assert.equal(built.entries.length, 1)
  const got = decompilePattern(built.entries[0].pattern)!
  assert.deepEqual(got.terms, ['alpha', 'bravo'])
  assert.deepEqual(got.opts, { leet: true, gap: true, repeat: 0, boundaries: true })
})

test('a list too long for one pattern comes back from each of its patterns', () => {
  const built = buildPatterns('alpha, bravo, charlie', { leet: true, gap: true })
  assert.equal(built.entries.length, 2)
  const back = built.entries.flatMap((e) => decompilePattern(e.pattern)!.terms).sort()
  assert.deepEqual(back, ['alpha', 'bravo', 'charlie'])
})

test('wildcards and word boundaries come back as the stars they were typed with', () => {
  const built = buildPatterns('alpha, *bravo*, charlie*, *delta')
  for (const entry of built.entries) {
    assert.deepEqual(decompilePattern(entry.pattern)!.terms, entry.terms)
  }
})

test('words with spaces come back with spaces, and a hyphen reads as a space because the pattern treats them the same', () => {
  const built = buildPatterns('foo bar, baz-qux', { leet: true, gap: true })
  const got = decompilePattern(built.entries[0].pattern)!
  assert.deepEqual(got.terms, ['baz qux', 'foo bar'])
  assert.deepEqual(rebuild(got), built.patterns)
})

test('repeat, leet and gap are each read from the pattern', () => {
  for (const [opts, expected] of [
    [{ repeat: 3 }, { leet: false, gap: false, repeat: 3 }],
    [{ leet: true, repeat: 2 }, { leet: true, gap: false, repeat: 2 }],
    [{ gap: true, repeat: 5, leet: true }, { leet: true, gap: true, repeat: 5 }],
  ] as const) {
    const got = decompilePattern(buildPatterns('alpha, bravo', opts).patterns[0])!
    assert.deepEqual({ leet: got.opts.leet, gap: got.opts.gap, repeat: got.opts.repeat }, expected)
  }
})

test('every option combination round trips on a few hundred random word lists', () => {
  let seed = 424242
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const word = () => {
    let w = ''
    for (let i = 0, n = 3 + Math.floor(rnd() * 8); i < n; i++) w += letters[Math.floor(rnd() * letters.length)]
    if (rnd() < 0.2) w = w.slice(0, 2) + ' ' + w.slice(3)
    return w.trim()
  }
  let checked = 0
  for (let round = 0; round < 250; round++) {
    const list = Array.from({ length: 1 + Math.floor(rnd() * 25) }, () => (rnd() < 0.15 ? `*${word()}*` : rnd() < 0.1 ? `${word()}*` : word()))
    const opts = { leet: rnd() < 0.5, gap: rnd() < 0.5, repeat: [0, 0, 2, 3, 5][Math.floor(rnd() * 5)], boundaries: rnd() < 0.7 }
    for (const entry of buildPatterns(list.join(','), opts).entries) {
      const got = decompilePattern(entry.pattern)
      assert.ok(got, `${JSON.stringify(opts)} ${entry.pattern}`)
      assert.deepEqual(got.terms, entry.terms)
      checked++
    }
  }
  assert.ok(checked > 250)
})

test('patterns that did not come from the builder are left alone', () => {
  for (const raw of ['foo|bar', '\\bbad\\b', '(?:a|b', 'a{2,3}', '[abc]+', '', '(?<![a-z0-9])', '(?:a|b)(', 'a.*b', '^start', 'end$']) {
    assert.equal(decompilePattern(raw), null, raw)
  }
})

test('whatever comes back always rebuilds to exactly the pattern it was given', () => {
  const base = buildPatterns('alpha, bravo, charlie', { leet: true, gap: true }).patterns[0]
  const noise = ['', ']', '[', '|', '?', 'z', '(?:', ')']
  let answered = 0
  for (let at = 0; at < base.length; at += 2) {
    for (const n of noise) {
      const mutated = base.slice(0, at) + n + base.slice(at + 1)
      const got = decompilePattern(mutated)
      if (got) {
        answered++
        assert.deepEqual(rebuild(got), [mutated])
      }
    }
  }
  assert.ok(answered >= 0)
})

test('a pattern that would expand into thousands of words is refused instead of hanging', () => {
  const started = Date.now()
  assert.equal(decompilePattern('[ab]'.repeat(16)), null)
  assert.ok(Date.now() - started < 2000)
})

function legacyDb(rows: Array<{ pattern: string; flags?: string }>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-decomp-'))
  const file = path.join(dir, 'a.sqlite')
  const legacy = new Database(file)
  legacy.exec(`
    CREATE TABLE word_filters (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, pattern TEXT NOT NULL,
      flags TEXT NOT NULL DEFAULT 'i', label TEXT NOT NULL, added_by TEXT NOT NULL, created_at_ms INTEGER NOT NULL
    );
  `)
  const insert = legacy.prepare(`INSERT INTO word_filters (guild_id, pattern, flags, label, added_by, created_at_ms) VALUES ('g1', ?, ?, 'old', 'u', 1)`)
  for (const r of rows) insert.run(r.pattern, r.flags ?? 'i')
  legacy.close()
  return { dir, file }
}

test('upgrading fills in the words of older filters, and only where it is certain', () => {
  const builtPatterns = buildPatterns('alpha, bravo', { leet: true, gap: true }).patterns
  const { dir, file } = legacyDb([
    { pattern: builtPatterns[0] },
    { pattern: 'foo|bar' },
    { pattern: builtPatterns[0], flags: 'm' },
  ])
  const d = initDb(file)
  const rows = d.listWordFiltersForGuild.all('g1') as StoredFilter[]
  assert.deepEqual(parseWordSource(rows[0].source)!.terms, ['alpha', 'bravo'])
  assert.equal(rows[1].source, null)
  assert.equal(rows[2].source, null)
  d.db.close()

  const again = initDb(file)
  const afterRestart = again.listWordFiltersForGuild.all('g1') as StoredFilter[]
  assert.deepEqual(afterRestart.map((r) => r.source), rows.map((r) => r.source))
  again.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an older filter now lists its words and a word can be taken out of it', () => {
  const pattern = buildPatterns('alpha, bravo', { leet: true, gap: true }).patterns[0]
  const { dir, file } = legacyDb([{ pattern }])
  const d = initDb(file)
  const rows = d.listWordFiltersForGuild.all('g1') as StoredFilter[]
  assert.equal(describeFilterRow(rows[0]), `**#${rows[0].id}** old (2 words): alpha, bravo`)

  const plan = planWordRemoval(rows, 'bravo')
  assert.deepEqual([plan.removed, plan.untracked, plan.updates.length], [['bravo'], 0, 1])
  const filter = compileWordFilters([{ id: 1, pattern: plan.updates[0].pattern, flags: 'i', label: 'x' }])
  assert.ok(matchingFilters(filter, 'alpha').length)
  assert.equal(matchingFilters(filter, 'bravo').length, 0)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
