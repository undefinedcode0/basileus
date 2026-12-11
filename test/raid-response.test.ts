import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { initDb } from '../src/db.js'

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-raid-'))
  return { dir, file: path.join(dir, 'data.sqlite') }
}

const snap = (channel: string, source: 'manual' | 'raid') => ({
  guild_id: 'g',
  channel_id: channel,
  role_id: 'everyone',
  allow_bits: '0',
  deny_bits: '0',
  created_at_ms: 1,
  source,
})

const sourceOf = (db: ReturnType<typeof initDb>, channel: string) =>
  (db.listLockdownSnapshotsBySource.all('g', 'raid') as Array<{ channel_id: string }>).some((r) => r.channel_id === channel) ? 'raid' : 'manual'

test('raid response settings default to off', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  const s = db.getGuildSettings('g')
  assert.equal(s.raid_response_mode, 'off')
  assert.equal(s.raid_response_minutes, 10)
  assert.equal(s.raid_slowmode_seconds, 30)
  db.updateGuildSettings('g', { raid_response_mode: 'lock', raid_response_minutes: 20 })
  assert.equal(db.getGuildSettings('g').raid_response_mode, 'lock')
  assert.equal(db.getGuildSettings('g').raid_response_minutes, 20)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a manual lock claims a channel the raid response already locked', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  db.upsertLockdownSnapshot.run(snap('c1', 'raid'))
  assert.equal(sourceOf(db, 'c1'), 'raid')
  db.upsertLockdownSnapshot.run(snap('c1', 'manual'))
  assert.equal(sourceOf(db, 'c1'), 'manual')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a raid lock never takes over a manual lock', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  db.upsertLockdownSnapshot.run(snap('c1', 'manual'))
  db.upsertLockdownSnapshot.run(snap('c1', 'raid'))
  assert.equal(sourceOf(db, 'c1'), 'manual')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a second lock keeps the original permission snapshot', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  db.upsertLockdownSnapshot.run({ ...snap('c1', 'raid'), allow_bits: '8', deny_bits: '16' })
  db.upsertLockdownSnapshot.run({ ...snap('c1', 'raid'), allow_bits: '0', deny_bits: '999' })
  const got = db.getLockdownSnapshot.get('g', 'c1', 'everyone') as { allow_bits: string; deny_bits: string }
  assert.deepEqual(got, { allow_bits: '8', deny_bits: '16' })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('slowmode snapshots keep the first previous value and track the latest applied value', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  db.upsertSlowmodeSnapshot.run({ guild_id: 'g', channel_id: 'c1', prev_seconds: 5, applied_seconds: 30, created_at_ms: 1 })
  db.upsertSlowmodeSnapshot.run({ guild_id: 'g', channel_id: 'c1', prev_seconds: 30, applied_seconds: 60, created_at_ms: 2 })
  assert.deepEqual(db.listSlowmodeSnapshots.all('g'), [{ channel_id: 'c1', prev_seconds: 5, applied_seconds: 60 }])
  db.deleteSlowmodeSnapshot.run('g', 'c1')
  assert.deepEqual(db.listSlowmodeSnapshots.all('g'), [])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('hasPendingScheduled sees guild-wide rows and ignores failed ones', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  assert.equal(db.hasPendingScheduled('g', null, 'raid_release'), false)
  const id = db.scheduleAction({ guild_id: 'g', user_id: null, action: 'raid_release', execute_at_ms: 1 })
  assert.equal(db.hasPendingScheduled('g', null, 'raid_release'), true)
  assert.equal(db.hasPendingScheduled('other', null, 'raid_release'), false)
  db.failScheduled(id, 'x')
  assert.equal(db.hasPendingScheduled('g', null, 'raid_release'), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an existing v7 database with lockdown snapshots upgrades and marks them manual', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  const raw = new Database(file)
  raw.exec('DROP TABLE slowmode_snapshots')
  raw.exec('ALTER TABLE lockdown_snapshots DROP COLUMN source')
  raw.exec("INSERT INTO lockdown_snapshots (guild_id, channel_id, role_id, allow_bits, deny_bits, created_at_ms) VALUES ('g','c1','everyone','0','0',1)")
  raw.pragma('user_version = 7')
  raw.close()
  void db
  const upgraded = initDb(file)
  assert.equal((upgraded.listLockdownSnapshotsBySource.all('g', 'manual') as unknown[]).length, 1)
  assert.equal((upgraded.listLockdownSnapshotsBySource.all('g', 'raid') as unknown[]).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})
