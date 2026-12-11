import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { initDb } from '../src/db.js'

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-sched-'))
  return { dir, file: path.join(dir, 'data.sqlite') }
}

test('scheduling replaces the pending row for the same guild, user and action', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  db.scheduleAction({ guild_id: 'g', user_id: 'u', action: 'unban', execute_at_ms: 5_000 })
  db.scheduleAction({ guild_id: 'g', user_id: 'u', action: 'unban', execute_at_ms: 9_000 })
  db.scheduleAction({ guild_id: 'g', user_id: 'other', action: 'unban', execute_at_ms: 6_000 })
  const due = db.listDueScheduled(10_000, 10)
  assert.deepEqual(due.map((r) => [r.user_id, r.execute_at_ms]), [['other', 6_000], ['u', 9_000]])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('only due rows are listed, oldest first, and respect the limit', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  for (const [u, at] of [['a', 300], ['b', 100], ['c', 200], ['d', 9_999]] as const) {
    db.scheduleAction({ guild_id: 'g', user_id: u, action: 'unban', execute_at_ms: at })
  }
  assert.deepEqual(db.listDueScheduled(1_000, 10).map((r) => r.user_id), ['b', 'c', 'a'])
  assert.deepEqual(db.listDueScheduled(1_000, 2).map((r) => r.user_id), ['b', 'c'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('cancel removes pending rows, including ones with no user', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  db.scheduleAction({ guild_id: 'g', user_id: 'u', action: 'unban', execute_at_ms: 1 })
  db.scheduleAction({ guild_id: 'g', user_id: null, action: 'lockdown_release', execute_at_ms: 1 })
  db.scheduleAction({ guild_id: 'g', user_id: null, action: 'lockdown_release', execute_at_ms: 2 })
  assert.equal(db.listDueScheduled(10, 10).filter((r) => r.action === 'lockdown_release').length, 1)
  assert.equal(db.cancelScheduledActions('g', 'u', 'unban'), 1)
  assert.equal(db.cancelScheduledActions('g', null, 'lockdown_release'), 1)
  assert.equal(db.listDueScheduled(10, 10).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('retry pushes a row out, fail stops it, complete deletes it', () => {
  const { dir, file } = tmpDb()
  const db = initDb(file)
  const id = db.scheduleAction({ guild_id: 'g', user_id: 'u', action: 'unban', execute_at_ms: 1 })
  db.retryScheduledAt(id, 5_000, 'nope')
  assert.equal(db.listDueScheduled(1_000, 10).length, 0)
  const [row] = db.listDueScheduled(5_000, 10)
  assert.equal(row.attempts, 1)
  db.failScheduled(id, 'nope again')
  assert.equal(db.listDueScheduled(99_999, 10).length, 0)
  const id2 = db.scheduleAction({ guild_id: 'g', user_id: 'v', action: 'unban', execute_at_ms: 1 })
  db.completeScheduled(id2)
  assert.equal(db.listDueScheduled(99_999, 10).length, 0)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('rows survive reopening the database file', () => {
  const { dir, file } = tmpDb()
  initDb(file).scheduleAction({ guild_id: 'g', user_id: 'u', action: 'unban', execute_at_ms: 1 })
  const again = initDb(file)
  assert.equal(again.listDueScheduled(10, 10).length, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('an existing v6 database upgrades to the latest schema and keeps its data', () => {
  const { dir, file } = tmpDb()
  const first = initDb(file)
  first.createModCase({ guild_id: 'g', action_type: 'ban', target_id: 't', target_tag: 't', moderator_id: 'm', moderator_tag: 'm', reason: 'r', created_at_ms: 1 })
  const raw = new Database(file)
  raw.exec('DROP TABLE scheduled_actions')
  raw.pragma('user_version = 6')
  raw.close()
  const upgraded = initDb(file)
  assert.equal(upgraded.getCaseByNumber.get('g', 1) !== undefined, true)
  upgraded.scheduleAction({ guild_id: 'g', user_id: 'u', action: 'unban', execute_at_ms: 1 })
  assert.equal(upgraded.listDueScheduled(10, 10).length, 1)
  assert.ok(fs.readdirSync(dir).some((f) => /premigrate-v6-to-v\d+/.test(f)))
  fs.rmSync(dir, { recursive: true, force: true })
})
