import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { initDb } from '../src/db.js'
import { wordFilterCommand } from '../src/commands.js'
import {
  compileWordFilters,
  describeFilterRow,
  matchingFilters,
  paginateLines,
  parseWordSource,
  planWordAdd,
  planWordRemoval,
  wordsStillCaught,
} from '../src/wordfilter.js'

import { botSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

const OPTS = { leet: false, gap: false, repeat: 0, boundaries: true }
const row = (id: number, terms: string[] | null, over: Record<string, unknown> = {}) => ({
  id,
  label: `row ${id}`,
  pattern: 'x',
  flags: 'i',
  source: terms ? JSON.stringify({ terms, opts: OPTS }) : null,
  ...over,
})
const found = (patterns: string[], text: string) =>
  matchingFilters(compileWordFilters(patterns.map((pattern, i) => ({ id: i + 1, pattern, flags: 'i', label: 'x' }))), text).length > 0

test('planWordAdd records which words went into each pattern and the options used', () => {
  const plan = planWordAdd('alpha, *beta*, gamma', { leet: true })
  assert.deepEqual(plan.entries.flatMap((e) => e.source.terms).sort(), ['*beta*', 'alpha', 'gamma'])
  for (const e of plan.entries) assert.deepEqual(e.source.opts, { leet: true, gap: false, repeat: 0, boundaries: true })
  assert.deepEqual(plan.entries.map((e) => e.pattern), plan.patterns)
})

test('each recorded word is caught by the pattern it is recorded against', () => {
  const plan = planWordAdd('alpha, bravo, *delta*, echo*')
  assert.ok(plan.entries.length >= 3)
  for (const entry of plan.entries) {
    for (const term of entry.source.terms) assert.ok(found([entry.pattern], term.replace(/\*/g, '')), term)
  }
})

test('removing one word rebuilds the pattern without it and the others still match', () => {
  const plan = planWordAdd('alpha, bravo, charlie', { leet: true })
  assert.equal(plan.entries.length, 1)
  const stored = [{ id: 7, label: 'bad', pattern: plan.entries[0].pattern, flags: 'i', source: JSON.stringify(plan.entries[0].source) }]

  const removal = planWordRemoval(stored, 'bravo')
  assert.deepEqual([removal.removed, removal.notFound, removal.deletes, removal.inserts.length], [['bravo'], [], [], 0])
  const [update] = removal.updates
  assert.equal(update.id, 7)
  assert.deepEqual(update.source.terms, ['alpha', 'charlie'])
  assert.deepEqual(update.source.opts, plan.entries[0].source.opts)
  assert.ok(found([update.pattern], 'alpha') && found([update.pattern], 'ch@rlie'.replace('@', 'a')))
  assert.equal(found([update.pattern], 'bravo'), false)
})

test('removing the last word of a filter deletes the filter', () => {
  const removal = planWordRemoval([row(3, ['solo'])], 'solo')
  assert.deepEqual([removal.deletes, removal.updates.length], [[3], 0])
})

test('removal matches a wildcard word by its bare text, ignoring case and lookalike letters', () => {
  assert.deepEqual(planWordRemoval([row(1, ['*zulu*'])], 'ZULU').deletes, [1])
  assert.deepEqual(planWordRemoval([row(2, ['yankee'])], 'yank\u0435e').deletes, [2])
})

test('words that are not in a tracked filter are reported, and filters with no word list are counted', () => {
  const removal = planWordRemoval([row(1, ['alpha']), row(2, null)], 'alpha, nothere')
  assert.deepEqual(removal.removed, ['alpha'])
  assert.deepEqual(removal.notFound, ['nothere'])
  assert.equal(removal.untracked, 1)
})

test('a removal that spans several filters rebuilds each of them', () => {
  const removal = planWordRemoval([row(1, ['alpha', 'bravo']), row(2, ['charlie', 'bravo']), row(3, ['delta'])], 'bravo')
  assert.deepEqual(removal.updates.map((u) => u.id), [1, 2])
  assert.deepEqual(removal.updates.map((u) => u.source.terms), [['alpha'], ['charlie']])
  assert.deepEqual(removal.removed, ['bravo'])
})

test('input with no words in it removes nothing', () => {
  const removal = planWordRemoval([row(1, ['alpha'])], ' , # just a comment ')
  assert.deepEqual([removal.removed, removal.updates, removal.deletes], [[], [], []])
})

test('stored word lists that are corrupt or empty are treated as untracked, and repeat is kept in range', () => {
  assert.equal(parseWordSource('{not json'), null)
  assert.equal(parseWordSource('{"terms":[]}'), null)
  assert.equal(parseWordSource('{"terms":[1,2]}'), null)
  assert.equal(parseWordSource(null), null)
  assert.equal(parseWordSource('{"terms":["a"],"opts":{"repeat":999}}')!.opts.repeat, 5)
  assert.deepEqual(planWordRemoval([row(1, null, { source: '{broken' })], 'a').untracked, 1)
})

test('the list shows words for tracked filters and regex for older ones', () => {
  assert.equal(describeFilterRow(row(7, ['alpha', 'bravo', 'charlie'], { label: 'bad' })), '**#7** bad (3 words): alpha, bravo, charlie')
  assert.equal(describeFilterRow(row(8, ['solo'], { label: 'one' })), '**#8** one (1 word): solo')
  const legacy = describeFilterRow(row(9, null, { label: 'old', pattern: 'a'.repeat(100) }))
  assert.ok(legacy.includes('raw regex') && legacy.includes('(cut short)'))
  assert.ok(!legacy.includes('a'.repeat(61)))
})

test('a long word list is cut with a count of what is left, and fits in the embed', () => {
  const terms = Array.from({ length: 200 }, (_, i) => `word${i}`)
  const line = describeFilterRow(row(1, terms))
  assert.match(line, /and \d+ more$/)
  assert.ok(line.length < 400)
})

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-wsrc-'))
  return { d: initDb(path.join(dir, 'a.sqlite')), dir, file: path.join(dir, 'a.sqlite') }
}

const insert = (d: ReturnType<typeof initDb>, guild: string, over: Record<string, unknown> = {}) =>
  d.insertWordFilter({ guild_id: guild, pattern: 'p', flags: 'i', label: 'l', added_by: 'u', created_at_ms: 1, ...over } as any)

test('a filter stores its source words, and one added without them reads back as null', () => {
  const { d, dir } = freshDb()
  const withSource = insert(d, 'g1', { source: JSON.stringify({ terms: ['a'], opts: OPTS }) })
  const without = insert(d, 'g1')
  const rows = d.listWordFiltersForGuild.all('g1') as Array<{ id: number; source: string | null }>
  assert.deepEqual(parseWordSource(rows.find((r) => r.id === withSource)!.source)!.terms, ['a'])
  assert.equal(rows.find((r) => r.id === without)!.source, null)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('updating a filter rewrites its pattern and words, and only inside its own server', () => {
  const { d, dir } = freshDb()
  const id = insert(d, 'g1')
  assert.equal(d.updateWordFilterPattern.run({ id, guild_id: 'g2', pattern: 'hacked', source: null }).changes, 0)
  assert.equal(d.updateWordFilterPattern.run({ id, guild_id: 'g1', pattern: 'new', source: '{"terms":["n"]}' }).changes, 1)
  const row = d.getWordFilterById.get(id, 'g1') as { pattern: string; source: string }
  assert.deepEqual([row.pattern, row.source], ['new', '{"terms":["n"]}'])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a database from before word tracking gets the column and its filters keep working', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-wsrc-legacy-'))
  const file = path.join(dir, 'a.sqlite')
  const legacy = new Database(file)
  legacy.exec(`
    CREATE TABLE word_filters (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, pattern TEXT NOT NULL,
      flags TEXT NOT NULL DEFAULT 'i', label TEXT NOT NULL, added_by TEXT NOT NULL, created_at_ms INTEGER NOT NULL
    );
    INSERT INTO word_filters (guild_id, pattern, label, added_by, created_at_ms) VALUES ('g1', 'foo|bar', 'legacy', 'u', 1);
  `)
  legacy.close()

  const d = initDb(file)
  const rows = d.listWordFiltersForGuild.all('g1') as Array<{ pattern: string; source: string | null }>
  assert.deepEqual([rows.length, rows[0].pattern, rows[0].source], [1, 'foo|bar', null])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/wordfilter removewords takes one required list of words', () => {
  const subs = (wordFilterCommand.toJSON() as any).options as any[]
  const sub = subs.find((o) => o.name === 'removewords')
  assert.ok(sub)
  assert.deepEqual(sub.options.map((o: any) => [o.name, o.type, o.required]), [['words', 3, true]])
  assert.ok(sub.description.length <= 100)
  assert.ok(subs.find((o) => o.name === 'list').description.length <= 100)
})

test('addwords stores the source words and the list reads them back', () => {
  const add = after("if (sub === 'addwords')", 4500)
  assert.ok(add.includes('source: JSON.stringify(entry.source)'))
  assert.ok(src.includes('renderFilterPage(guild.id, 0, interaction.user.id)'))
  const pager = fs.readFileSync(new URL('../src/filterpager.ts', import.meta.url), 'utf8')
  assert.ok(pager.includes('describeFilterRow(r)'), 'the pager lists filters with the word-style lines')
})

test('removewords checks every rebuilt pattern before it writes, and writes in one transaction', () => {
  const block = after("if (sub === 'removewords')", 3500)
  const validate = block.indexOf('validateRegexSafety(')
  const write = block.indexOf('db.transaction(')
  assert.ok(validate >= 0 && write > validate)
  assert.ok(block.includes('invalidateWordFilterCache(guild.id)'))
})

test('the build script keeps the source words for the rows it inserts', () => {
  const script = fs.readFileSync(new URL('../scripts/build-wordfilter.ts', import.meta.url), 'utf8')
  assert.ok(script.includes('source: JSON.stringify(entry.source)'))
})

const storedFrom = (plan: ReturnType<typeof planWordAdd>): StoredFilter[] =>
  plan.entries.map((e, i) => ({ id: i + 1, label: `l${i + 1}`, pattern: e.pattern, flags: 'i', source: JSON.stringify(e.source) }))

test('a removed word is reported as still caught when a leet spelling of it stays in the filter', () => {
  const stored = storedFrom(planWordAdd('tea, t3a', { leet: true }))
  const plan = planWordRemoval(stored, 't3a')
  assert.deepEqual(plan.removed, ['t3a'])
  assert.deepEqual(wordsStillCaught(stored, plan), ['t3a'])
})

test('a removed two-word entry is still caught while one of its parts stays', () => {
  const stored = storedFrom(planWordAdd('foo bar, bar', { leet: true, gap: true }))
  const plan = planWordRemoval(stored, 'foo bar')
  assert.deepEqual(wordsStillCaught(stored, plan), ['foo bar'])
})

test('a removed word is still caught while a wildcard word inside it stays, even in another filter', () => {
  const stored = storedFrom(planWordAdd('*foo*, foobar'))
  assert.equal(stored.length, 2)
  const plan = planWordRemoval(stored, 'foobar')
  assert.deepEqual(plan.deletes.length + plan.updates.length, 1)
  assert.deepEqual(wordsStillCaught(stored, plan), ['foobar'])
})

test('a word that really is gone is not reported as still caught', () => {
  const stored = storedFrom(planWordAdd('alpha, bravo, *charlie*'))
  const plan = planWordRemoval(stored, 'bravo, charlie')
  assert.deepEqual(plan.removed.sort(), ['bravo', 'charlie'])
  assert.deepEqual(wordsStillCaught(stored, plan), [])
})

test('removewords tells the moderator which removed words are still caught', () => {
  const block = after("if (sub === 'removewords')", 4500)
  assert.ok(block.includes('wordsStillCaught(stored, plan)'))
  assert.ok(block.includes("name: 'Still caught'"))
})

test('a long list is split into pages of whole lines that each fit an embed', () => {
  const lines = Array.from({ length: 159 }, (_, i) => `**#${i}** filter ${i} (3 words): ${'word, '.repeat(12)}`)
  const pages = paginateLines(lines)
  assert.ok(pages.length > 1)
  for (const page of pages) assert.ok(page.join('\n').length <= 3800)
  assert.deepEqual(pages.flat(), lines)
})

test('paging handles an empty list, one page, and a single line longer than a page', () => {
  assert.deepEqual(paginateLines([]), [])
  assert.deepEqual(paginateLines(['a', 'b']), [['a', 'b']])
  assert.deepEqual(paginateLines(['x'.repeat(50), 'y'.repeat(50)], 60), [['x'.repeat(50)], ['y'.repeat(50)]])
  assert.deepEqual(paginateLines(['z'.repeat(500)], 60), [['z'.repeat(500)]])
})

test('/wordfilter list takes no options, because paging is done with buttons on the message', () => {
  const list = ((wordFilterCommand.toJSON() as any).options as any[]).find((o) => o.name === 'list')
  assert.equal((list.options ?? []).length, 0)
  assert.ok(list.description.length <= 100)
  assert.ok(src.includes("if (sub === 'list') {\n    await interaction.reply({ ...renderFilterPage(guild.id, 0, interaction.user.id), flags: MessageFlags.Ephemeral })"))
})
