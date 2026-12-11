import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { initDb } from '../src/db.js'

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'basil-db-'))
}

test('getGuildSettings writes once per guild, then serves from cache', () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  const changes = () => d.db.prepare('SELECT total_changes()').pluck().get() as number
  d.getGuildSettings('g1')
  const afterFirst = changes()
  for (let i = 0; i < 50; i++) d.getGuildSettings('g1')
  assert.equal(changes(), afterFirst)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('purge transcripts round trip and prune by age', () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  const id = d.savePurgeTranscript({ guild_id: 'g1', channel_id: 'c1', message_count: 2, created_at_ms: 1000, parts: ['one', 'two'] })
  assert.deepEqual(d.getPurgeTranscript(id)?.parts, ['one', 'two'])
  d.prunePurgeTranscripts.run(5000)
  assert.equal(d.getPurgeTranscript(id), undefined)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('updateGuildSettings invalidates the settings cache', () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  assert.equal(d.getGuildSettings('g1').mention_limit, 0)
  d.updateGuildSettings('g1', { mention_limit: 6 })
  assert.equal(d.getGuildSettings('g1').mention_limit, 6)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('migrations stamp user_version and a reopen leaves data alone', () => {
  const dir = tempDir()
  const p = path.join(dir, 'a.sqlite')
  const first = initDb(p)
  assert.equal(first.db.pragma('user_version', { simple: true }), 12)
  first.updateGuildSettings('g1', { log_channel_id: 'c1' })
  first.db.close()

  const second = initDb(p)
  assert.equal(second.db.pragma('user_version', { simple: true }), 12)
  assert.equal(second.getGuildSettings('g1').log_channel_id, 'c1')
  second.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('scam_detections missing only the newer columns still gets them', () => {
  const dir = tempDir()
  const p = path.join(dir, 'a.sqlite')
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE scam_detections (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT NOT NULL,
      message_id TEXT NOT NULL, user_id TEXT NOT NULL, attachment_url TEXT, dhash TEXT, ahash TEXT, phash TEXT,
      matched_hash_id INTEGER, ocr_excerpt TEXT, heuristic_score INTEGER, heuristic_hits TEXT,
      action_taken TEXT NOT NULL, created_at_ms INTEGER NOT NULL
    );
  `)
  legacy.close()

  const d = initDb(p)
  const cols = (d.db.prepare('PRAGMA table_info(scam_detections)').all() as Array<{ name: string }>).map((c) => c.name)
  assert.ok(cols.includes('matched_algorithms'))
  assert.ok(cols.includes('match_distances'))
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('pruneAuditLogs and pruneScamDetections drop only rows older than the cutoff', () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  const audit = (id: string, at: number) =>
    d.insertAudit.run({ event_type: 'edit', message_id: id, guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'x', content_after: 'y', attachments_json: null, message_created_at_ms: 1, event_at_ms: at })
  audit('old', 1000)
  audit('new', 9000)
  const detection = (id: string, at: number) =>
    d.insertScamDetection.run({
      guild_id: 'g1', channel_id: 'c1', message_id: id, user_id: 'u1', attachment_url: null, dhash: null, ahash: null, phash: null,
      matched_hash_id: null, matched_algorithms: null, match_distances: null, ocr_excerpt: null, heuristic_score: 0, heuristic_hits: null,
      action_taken: 'alert_only', created_at_ms: at,
    })
  detection('old', 1000)
  detection('new', 9000)

  d.pruneAuditLogs.run(5000)
  d.pruneScamDetections.run(5000)

  const count = (table: string) => d.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number
  assert.equal(count('audit_logs'), 1)
  assert.equal(count('scam_detections'), 1)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('pruneStaleAppealOffers drops only old offers that were never submitted', () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  const offer = (created_at_ms: number) =>
    d.insertAppeal({ guild_id: 'g1', user_id: 'u1', action: 'ban', action_reason: 'r', moderator_id: 'm', created_at_ms })
  const oldOffer = offer(1000)
  const oldSubmitted = offer(1000)
  const newOffer = offer(9000)
  d.submitAppeal.run({ id: oldSubmitted, text: 'please reconsider this', now: 2000 })

  d.pruneStaleAppealOffers.run(5000)

  assert.equal(d.getAppeal.get(oldOffer), undefined)
  assert.ok(d.getAppeal.get(oldSubmitted))
  assert.ok(d.getAppeal.get(newOffer))
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('backupTo writes a readable snapshot and skips a second run on the same day', async () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  d.updateGuildSettings('g1', { mention_limit: 4 })
  const backups = path.join(dir, 'backups')

  const dest = await d.backupTo(backups)
  const mtime = fs.statSync(dest).mtimeMs
  await d.backupTo(backups)
  assert.equal(fs.statSync(dest).mtimeMs, mtime)
  assert.equal(fs.existsSync(`${dest}.tmp`), false)

  const copy = new Database(dest, { readonly: true })
  assert.equal(copy.prepare('SELECT mention_limit FROM guild_settings WHERE guild_id = ?').pluck().get('g1'), 4)
  copy.close()
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('backupTo keeps only the newest N daily files and ignores unrelated files', async () => {
  const dir = tempDir()
  const d = initDb(path.join(dir, 'a.sqlite'))
  const backups = path.join(dir, 'backups')
  fs.mkdirSync(backups)
  for (let day = 1; day <= 9; day++) fs.writeFileSync(path.join(backups, `data-2020-01-0${day}.sqlite`), '')
  fs.writeFileSync(path.join(backups, 'notes.txt'), 'keep me')

  await d.backupTo(backups, 3)

  const left = fs.readdirSync(backups).sort()
  const today = new Date().toISOString().slice(0, 10)
  assert.deepEqual(left, ['data-2020-01-08.sqlite', 'data-2020-01-09.sqlite', `data-${today}.sqlite`, 'notes.txt'])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
