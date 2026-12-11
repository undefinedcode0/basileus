import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { listMigrationSnapshots, pruneMigrationSnapshots } from '../src/snapshots.js'

function setup(names: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-snap-'))
  for (const n of names) fs.writeFileSync(path.join(dir, n), 'x')
  return { dir, dbPath: path.join(dir, 'data.sqlite') }
}

const all = [
  'data.sqlite',
  'data.sqlite-wal',
  'data.sqlite.premigrate-v4-to-v5.sqlite',
  'data.sqlite.premigrate-v5-to-v6.sqlite',
  'data.sqlite.premigrate-v6-to-v8.sqlite',
  'data.sqlite.premigrate-v8-to-v10.sqlite',
  'data.sqlite.premigrate-v10-to-v11.sqlite',
  'data.sqlite.premigrate-v11-to-v12.sqlite',
  'other.sqlite.premigrate-v1-to-v2.sqlite',
  'notes.txt',
]

test('snapshots are listed newest first by migration version, not by name', () => {
  const { dir, dbPath } = setup(all)
  const names = listMigrationSnapshots(dbPath).map((f) => path.basename(f))
  assert.deepEqual(names, [
    'data.sqlite.premigrate-v11-to-v12.sqlite',
    'data.sqlite.premigrate-v10-to-v11.sqlite',
    'data.sqlite.premigrate-v8-to-v10.sqlite',
    'data.sqlite.premigrate-v6-to-v8.sqlite',
    'data.sqlite.premigrate-v5-to-v6.sqlite',
    'data.sqlite.premigrate-v4-to-v5.sqlite',
  ])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('pruning keeps the newest snapshot and touches nothing else', () => {
  const { dir, dbPath } = setup(all)
  const removed = pruneMigrationSnapshots(dbPath)
  assert.equal(removed.length, 5)
  assert.deepEqual(fs.readdirSync(dir).sort(), [
    'data.sqlite',
    'data.sqlite-wal',
    'data.sqlite.premigrate-v11-to-v12.sqlite',
    'notes.txt',
    'other.sqlite.premigrate-v1-to-v2.sqlite',
  ])
  assert.deepEqual(pruneMigrationSnapshots(dbPath), [], 'a second run has nothing left to remove')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('keep can be raised, and a missing directory is not an error', () => {
  const { dir, dbPath } = setup(all)
  assert.equal(pruneMigrationSnapshots(dbPath, 3).length, 3)
  assert.equal(listMigrationSnapshots(dbPath).length, 3)
  fs.rmSync(dir, { recursive: true, force: true })
  assert.deepEqual(listMigrationSnapshots(dbPath), [])
})

test('a database path with regex characters in its name only matches its own snapshots', () => {
  const { dir } = setup(['a+b.sqlite.premigrate-v1-to-v2.sqlite', 'aab.sqlite.premigrate-v1-to-v2.sqlite'])
  const names = listMigrationSnapshots(path.join(dir, 'a+b.sqlite')).map((f) => path.basename(f))
  assert.deepEqual(names, ['a+b.sqlite.premigrate-v1-to-v2.sqlite'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('hourly maintenance prunes snapshots using the same path the database was opened with', () => {
  const read = (f: string) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
  assert.match(read('store.ts'), /export const DB_PATH = process\.env\.DB_PATH \?\? '\.\/data\.sqlite'\s+export const store = initDb\(DB_PATH\)/)
  const m = read('maintenance.ts')
  const fn = m.indexOf('export function pruneHistory')
  assert.ok(m.indexOf('pruneMigrationSnapshots(DB_PATH)', fn) > fn)
})
