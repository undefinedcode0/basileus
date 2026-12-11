import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { initDb } from '../src/db.js'
import { parseDynoLog, planDynoImport } from '../src/dynoimport.js'

function tempDbPath(): string {
  return path.join(os.tmpdir(), `antiscam-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`)
}

function cleanup(p: string) {
  for (const suffix of ['', '-shm', '-wal']) fs.rmSync(p + suffix, { force: true })
  const dir = path.dirname(p)
  const prefix = `${path.basename(p)}.premigrate-`
  for (const f of fs.readdirSync(dir)) if (f.startsWith(prefix)) fs.rmSync(path.join(dir, f), { force: true })
}

test('fresh database: guild settings get sane defaults', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const s = d.getGuildSettings('111')
  assert.equal(s.log_channel_id, null)
  assert.equal(s.antiscam_enabled, 1)
  assert.equal(s.invite_filter_enabled, 0)
  assert.equal(s.ad_filter_enabled, 0)
  assert.equal(s.mention_limit, 0)
  assert.equal(s.join_gate_enabled, 0)
  assert.deepEqual(
    [s.join_gate_min_age_days, s.join_gate_burst, s.join_gate_window_seconds, s.join_gate_action],
    [7, 5, 60, 'alert'],
  )
  d.db.close()
  cleanup(p)
})

test('updateGuildSettings applies only known fields and only what is passed', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.updateGuildSettings('111', { invite_filter_enabled: 1, ad_filter_enabled: 1, mention_limit: 8, join_gate_action: 'kick' })
  const s = d.getGuildSettings('111')
  assert.equal(s.invite_filter_enabled, 1)
  assert.equal(s.ad_filter_enabled, 1)
  assert.equal(s.mention_limit, 8)
  assert.equal(s.join_gate_action, 'kick')
  assert.equal(s.antiscam_enabled, 1) // untouched field unaffected

  // @ts-expect-error deliberately passing an unknown key to prove the allow-list holds
  d.updateGuildSettings('111', { evil_column: 'x', antiscam_enabled: 0 })
  assert.equal(d.getGuildSettings('111').antiscam_enabled, 0)
  d.db.close()
  cleanup(p)
})

test('scam hash scoping: shared (guild_id null) visible everywhere, scoped visible only to its guild', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.insertScamHash.run({ guild_id: null, added_guild_id: '222', dhash: 'd1', ahash: 'a1', phash: 'p1', label: 'shared', added_by: 'u1', created_at_ms: 1 })
  d.insertScamHash.run({ guild_id: '111', added_guild_id: '111', dhash: 'd2', ahash: 'a2', phash: 'p2', label: 'scoped-to-111', added_by: 'u2', created_at_ms: 2 })

  const seenBy111 = d.listScamHashesForGuild.all('111').map((r: any) => r.label).sort()
  const seenBy333 = d.listScamHashesForGuild.all('333').map((r: any) => r.label).sort()
  assert.deepEqual(seenBy111, ['scoped-to-111', 'shared'])
  assert.deepEqual(seenBy333, ['shared'])
  d.db.close()
  cleanup(p)
})

test('deleteScamHashById removes the row', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const info = d.insertScamHash.run({ guild_id: '111', added_guild_id: '111', dhash: 'd', ahash: 'a', phash: 'ph', label: 'x', added_by: 'u', created_at_ms: 1 })
  const id = info.lastInsertRowid as number
  assert.ok(d.getScamHash.get(id))
  d.deleteScamHashById.run(id)
  assert.equal(d.getScamHash.get(id), undefined)
  d.db.close()
  cleanup(p)
})

test('migration: a pre-multi-hash, pre-automod database upgrades in place without losing data', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY, log_channel_id TEXT,
      antiscam_enabled INTEGER NOT NULL DEFAULT 1, antiscam_action TEXT NOT NULL DEFAULT 'ban',
      antiscam_dm_before_action INTEGER NOT NULL DEFAULT 1,
      antiscam_phash_distance_max INTEGER NOT NULL DEFAULT 10,
      antiscam_ocr_score_min INTEGER NOT NULL DEFAULT 60, updated_at_ms INTEGER NOT NULL);
    CREATE TABLE scam_hashes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT, dhash TEXT NOT NULL, ahash TEXT, phash TEXT,
      label TEXT NOT NULL, added_by TEXT NOT NULL, created_at_ms INTEGER NOT NULL);
  `)
  legacy.prepare(`INSERT INTO guild_settings (guild_id, log_channel_id, antiscam_action, updated_at_ms) VALUES ('111', '999', 'kick', 1)`).run()
  legacy.prepare(`INSERT INTO scam_hashes (guild_id, dhash, ahash, phash, label, added_by, created_at_ms) VALUES (NULL, 'aaaa', 'bbbb', 'cccc', 'legacy-shared', 'u1', 1)`).run()
  legacy.close()

  const d = initDb(p)
  const s = d.getGuildSettings('111')
  assert.equal(s.log_channel_id, '999', 'pre-existing setting must survive migration')
  assert.equal(s.antiscam_action, 'kick', 'pre-existing setting must survive migration')
  assert.equal(s.invite_filter_enabled, 0, 'new column gets its default')
  assert.equal(s.ad_filter_enabled, 0, 'ad filter column is added by migration with its default')

  const legacyHash = d.getScamHash.get(1) as any
  assert.equal(legacyHash.label, 'legacy-shared')
  assert.equal(legacyHash.added_guild_id, null, 'legacy row has no added_guild_id, migrates to null not a crash')

  d.db.close()
  cleanup(p)
})

test('message_cache: insert then read back', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.upsertCachedMessage.run({
    message_id: 'm1', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'alice',
    content: 'hello world', attachments_json: null, created_at_ms: 1000, edited_at_ms: 999999,
  })
  const row = d.getCachedMessage.get('m1') as any
  assert.equal(row.content, 'hello world')
  assert.equal(row.author_tag, 'alice')
  assert.equal(row.edited_at_ms, null, 'a brand-new row must NOT pick up the edited_at_ms param - only ON CONFLICT does')
  d.db.close()
  cleanup(p)
})

test('message_cache: re-upsert on edit updates content and sets edited_at_ms, preserves created_at_ms', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.upsertCachedMessage.run({
    message_id: 'm1', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'alice',
    content: 'original', attachments_json: null, created_at_ms: 1000, edited_at_ms: 1,
  })
  d.upsertCachedMessage.run({
    message_id: 'm1', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'alice',
    content: 'edited into something else', attachments_json: null, created_at_ms: 1000, edited_at_ms: 5000,
  })
  const row = d.getCachedMessage.get('m1') as any
  assert.equal(row.content, 'edited into something else')
  assert.equal(row.edited_at_ms, 5000)
  assert.equal(row.created_at_ms, 1000, 'created_at_ms must not change on a content update')
  d.db.close()
  cleanup(p)
})

test('message_cache: missing id returns undefined, not a throw', () => {
  const p = tempDbPath()
  const d = initDb(p)
  assert.equal(d.getCachedMessage.get('does-not-exist'), undefined)
  d.db.close()
  cleanup(p)
})

test('pruneCachedMessages: removes only rows older than the cutoff', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.upsertCachedMessage.run({ message_id: 'old', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content: 'x', attachments_json: null, created_at_ms: 1000, edited_at_ms: 1 })
  d.upsertCachedMessage.run({ message_id: 'new', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content: 'y', attachments_json: null, created_at_ms: 9_000_000, edited_at_ms: 1 })
  d.pruneCachedMessages.run(5000)
  assert.equal(d.getCachedMessage.get('old'), undefined)
  assert.ok(d.getCachedMessage.get('new'))
  d.db.close()
  cleanup(p)
})

test('migration: a database from before message_cache existed upgrades in place', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY, log_channel_id TEXT,
      antiscam_enabled INTEGER NOT NULL DEFAULT 1, antiscam_action TEXT NOT NULL DEFAULT 'ban',
      antiscam_dm_before_action INTEGER NOT NULL DEFAULT 1,
      antiscam_phash_distance_max INTEGER NOT NULL DEFAULT 10,
      antiscam_ocr_score_min INTEGER NOT NULL DEFAULT 60,
      invite_filter_enabled INTEGER NOT NULL DEFAULT 0, mention_limit INTEGER NOT NULL DEFAULT 0,
      join_gate_enabled INTEGER NOT NULL DEFAULT 0, join_gate_min_age_days INTEGER NOT NULL DEFAULT 7,
      join_gate_burst INTEGER NOT NULL DEFAULT 5, join_gate_window_seconds INTEGER NOT NULL DEFAULT 60,
      join_gate_action TEXT NOT NULL DEFAULT 'alert', updated_at_ms INTEGER NOT NULL);
  `)
  legacy.prepare(`INSERT INTO guild_settings (guild_id, log_channel_id, updated_at_ms) VALUES ('111', '999', 1)`).run()
  legacy.close()

  const d = initDb(p) // must not throw even though message_cache never existed in this file
  assert.equal(d.getGuildSettings('111').log_channel_id, '999')
  d.upsertCachedMessage.run({ message_id: 'm1', guild_id: '111', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content: 'works now', attachments_json: null, created_at_ms: 1, edited_at_ms: 1 })
  assert.equal((d.getCachedMessage.get('m1') as any).content, 'works now')
  d.db.close()
  cleanup(p)
})

test('audit history: listAuditForUser filters by guild and author, newest first', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.insertAudit.run({ event_type: 'edit', message_id: 'm1', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'x', content_after: 'y', attachments_json: null, message_created_at_ms: 1, event_at_ms: 1000 })
  d.insertAudit.run({ event_type: 'delete', message_id: 'm2', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'z', content_after: null, attachments_json: null, message_created_at_ms: 1, event_at_ms: 2000 })
  d.insertAudit.run({ event_type: 'edit', message_id: 'm3', guild_id: 'g1', channel_id: 'c1', author_id: 'u2', author_tag: 'b', content_before: 'q', content_after: 'r', attachments_json: null, message_created_at_ms: 1, event_at_ms: 3000 })
  d.insertAudit.run({ event_type: 'edit', message_id: 'm4', guild_id: 'g2', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'p', content_after: 's', attachments_json: null, message_created_at_ms: 1, event_at_ms: 4000 })

  const rows = d.listAuditForUser.all('g1', 'u1', { event_type: null, limit: 10 }) as any[]
  assert.equal(rows.length, 2, 'only g1/u1 rows, not g1/u2 or g2/u1')
  assert.deepEqual(rows.map((r) => r.event_type), ['delete', 'edit'], 'newest first')
  d.db.close()
  cleanup(p)
})

test('audit history: event_type filter narrows results, null means both', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.insertAudit.run({ event_type: 'edit', message_id: 'm1', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'x', content_after: 'y', attachments_json: null, message_created_at_ms: 1, event_at_ms: 1000 })
  d.insertAudit.run({ event_type: 'delete', message_id: 'm2', guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'z', content_after: null, attachments_json: null, message_created_at_ms: 1, event_at_ms: 2000 })

  assert.equal((d.listAuditForUser.all('g1', 'u1', { event_type: 'edit', limit: 10 }) as any[]).length, 1)
  assert.equal((d.listAuditForUser.all('g1', 'u1', { event_type: 'delete', limit: 10 }) as any[]).length, 1)
  assert.equal((d.listAuditForUser.all('g1', 'u1', { event_type: null, limit: 10 }) as any[]).length, 2)
  d.db.close()
  cleanup(p)
})

test('audit history: limit caps rows returned, count reflects the true total', () => {
  const p = tempDbPath()
  const d = initDb(p)
  for (let i = 0; i < 5; i++) {
    d.insertAudit.run({ event_type: 'edit', message_id: `m${i}`, guild_id: 'g1', channel_id: 'c1', author_id: 'u1', author_tag: 'a', content_before: 'x', content_after: 'y', attachments_json: null, message_created_at_ms: 1, event_at_ms: 1000 + i })
  }
  const rows = d.listAuditForUser.all('g1', 'u1', { event_type: null, limit: 2 }) as any[]
  const total = (d.countAuditForUser.get('g1', 'u1', { event_type: null }) as any).count
  assert.equal(rows.length, 2, 'limit caps the rows returned')
  assert.equal(total, 5, 'count is unaffected by limit')
  d.db.close()
  cleanup(p)
})

test('audit history: a user with no events returns empty, not a throw', () => {
  const p = tempDbPath()
  const d = initDb(p)
  assert.deepEqual(d.listAuditForUser.all('g1', 'nobody', { event_type: null, limit: 10 }), [])
  assert.equal((d.countAuditForUser.get('g1', 'nobody', { event_type: null }) as any).count, 0)
  d.db.close()
  cleanup(p)
})

test('mod_cases: case numbers start at 1 and increment sequentially within a guild', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const n1 = d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 'u1', target_tag: 'alice', moderator_id: 'm1', moderator_tag: 'mod', reason: 'r1', created_at_ms: 1 })
  const n2 = d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u2', target_tag: 'bob', moderator_id: 'm1', moderator_tag: 'mod', reason: 'r2', created_at_ms: 2 })
  const n3 = d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 'u3', target_tag: 'carol', moderator_id: 'm1', moderator_tag: 'mod', reason: 'r3', created_at_ms: 3 })
  assert.deepEqual([n1, n2, n3], [1, 2, 3])
  d.db.close()
  cleanup(p)
})

test('mod_cases: numbering is per-guild, not global - two guilds both start at 1 independently', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const g1n1 = d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 'u1', target_tag: 'a', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 1 })
  const g2n1 = d.createModCase({ guild_id: 'g2', action_type: 'ban', target_id: 'u2', target_tag: 'b', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 2 })
  const g1n2 = d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u3', target_tag: 'c', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 3 })
  assert.equal(g1n1, 1)
  assert.equal(g2n1, 1, 'a second guild starts its own numbering at 1, independent of guild 1')
  assert.equal(g1n2, 2, 'guild 1 continues its own sequence unaffected by guild 2')
  d.db.close()
  cleanup(p)
})

test('mod_cases: getCaseByNumber returns the right case, scoped to guild', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u1', target_tag: 'alice', moderator_id: 'm1', moderator_tag: 'mod', reason: 'spamming', created_at_ms: 1000 })

  const found = d.getCaseByNumber.get('g1', 1) as any
  assert.equal(found.action_type, 'ban')
  assert.equal(found.target_tag, 'alice')
  assert.equal(found.reason, 'spamming')

  assert.equal(d.getCaseByNumber.get('g2', 1), undefined, 'same case number in a different guild must not match')
  assert.equal(d.getCaseByNumber.get('g1', 999), undefined, 'a case number that was never assigned returns nothing')
  d.db.close()
  cleanup(p)
})

test('mod_cases: listCasesForUser returns that user\'s cases in a guild, newest first', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 'u1', target_tag: 'alice', moderator_id: 'm', moderator_tag: 'mod', reason: 'r1', created_at_ms: 1000 })
  d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u2', target_tag: 'bob', moderator_id: 'm', moderator_tag: 'mod', reason: 'r2', created_at_ms: 2000 })
  d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u1', target_tag: 'alice', moderator_id: 'm', moderator_tag: 'mod', reason: 'r3', created_at_ms: 3000 })

  const rows = d.listCasesForUser.all('g1', 'u1', 10) as any[]
  assert.equal(rows.length, 2, 'only u1\'s cases, not u2\'s')
  assert.deepEqual(rows.map((r) => r.case_number), [3, 1], 'newest first')
  d.db.close()
  cleanup(p)
})

test('migration: a database from before mod_cases existed upgrades in place (new table, no data to preserve)', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY, log_channel_id TEXT,
      antiscam_enabled INTEGER NOT NULL DEFAULT 1, antiscam_action TEXT NOT NULL DEFAULT 'ban',
      antiscam_dm_before_action INTEGER NOT NULL DEFAULT 1,
      antiscam_phash_distance_max INTEGER NOT NULL DEFAULT 10,
      antiscam_ocr_score_min INTEGER NOT NULL DEFAULT 60,
      invite_filter_enabled INTEGER NOT NULL DEFAULT 0, mention_limit INTEGER NOT NULL DEFAULT 0,
      join_gate_enabled INTEGER NOT NULL DEFAULT 0, join_gate_min_age_days INTEGER NOT NULL DEFAULT 7,
      join_gate_burst INTEGER NOT NULL DEFAULT 5, join_gate_window_seconds INTEGER NOT NULL DEFAULT 60,
      join_gate_action TEXT NOT NULL DEFAULT 'alert', updated_at_ms INTEGER NOT NULL);
  `)
  legacy.prepare(`INSERT INTO guild_settings (guild_id, updated_at_ms) VALUES ('111', 1)`).run()
  legacy.close()

  const d = initDb(p) // must not throw even though mod_cases never existed in this file
  const n = d.createModCase({ guild_id: '111', action_type: 'kick', target_id: 'u1', target_tag: 'a', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 1 })
  assert.equal(n, 1, 'numbering starts fresh at 1 on a database that never had the table')
  d.db.close()
  cleanup(p)
})

test('mod_cases: updateCaseReason changes the reason and records who/when', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u1', target_tag: 'alice', moderator_id: 'm1', moderator_tag: 'mod', reason: 'original reason', created_at_ms: 1000 })

  const ok = d.updateCaseReason({ guild_id: 'g1', case_number: 1, reason: 'corrected reason', edited_by: 'm2', edited_at_ms: 5000 })
  assert.equal(ok, true)

  const row = d.getCaseByNumber.get('g1', 1) as any
  assert.equal(row.reason, 'corrected reason')
  assert.equal(row.edited_by, 'm2')
  assert.equal(row.edited_at_ms, 5000)
  d.db.close()
  cleanup(p)
})

test('mod_cases: a fresh case has no edit fields set', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 'u1', target_tag: 'alice', moderator_id: 'm1', moderator_tag: 'mod', reason: 'r', created_at_ms: 1000 })
  const row = d.getCaseByNumber.get('g1', 1) as any
  assert.equal(row.edited_by, null)
  assert.equal(row.edited_at_ms, null)
  d.db.close()
  cleanup(p)
})

test('mod_cases: updateCaseReason on a nonexistent case returns false, changes nothing', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const ok = d.updateCaseReason({ guild_id: 'g1', case_number: 999, reason: 'x', edited_by: 'm', edited_at_ms: 1 })
  assert.equal(ok, false)
  d.db.close()
  cleanup(p)
})

test('mod_cases: updateCaseReason is scoped to guild - same case number in another guild is untouched', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'u1', target_tag: 'a', moderator_id: 'm', moderator_tag: 'mod', reason: 'g1 reason', created_at_ms: 1 })
  d.createModCase({ guild_id: 'g2', action_type: 'ban', target_id: 'u2', target_tag: 'b', moderator_id: 'm', moderator_tag: 'mod', reason: 'g2 reason', created_at_ms: 2 })

  d.updateCaseReason({ guild_id: 'g1', case_number: 1, reason: 'edited', edited_by: 'm', edited_at_ms: 10 })

  assert.equal((d.getCaseByNumber.get('g1', 1) as any).reason, 'edited')
  assert.equal((d.getCaseByNumber.get('g2', 1) as any).reason, 'g2 reason', 'guild 2\'s case #1 must be untouched')
  d.db.close()
  cleanup(p)
})

test('migration: a database with mod_cases from before edited_by/edited_at_ms existed upgrades in place', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY, updated_at_ms INTEGER NOT NULL);
    CREATE TABLE mod_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, case_number INTEGER NOT NULL,
      action_type TEXT NOT NULL, target_id TEXT NOT NULL, target_tag TEXT NOT NULL,
      moderator_id TEXT NOT NULL, moderator_tag TEXT NOT NULL, reason TEXT NOT NULL, created_at_ms INTEGER NOT NULL
    );
  `)
  legacy.prepare(`INSERT INTO guild_settings (guild_id, updated_at_ms) VALUES ('111', 1)`).run()
  legacy.prepare(`INSERT INTO mod_cases (guild_id, case_number, action_type, target_id, target_tag, moderator_id, moderator_tag, reason, created_at_ms) VALUES ('111', 1, 'ban', 'u1', 'alice', 'm1', 'mod', 'old case, no edit columns yet', 1)`).run()
  legacy.close()

  const d = initDb(p) // must not throw even though edited_by/edited_at_ms never existed in this file
  const existing = d.getCaseByNumber.get('111', 1) as any
  assert.equal(existing.reason, 'old case, no edit columns yet', 'pre-existing case survives the migration')
  assert.equal(existing.edited_by, null)

  const ok = d.updateCaseReason({ guild_id: '111', case_number: 1, reason: 'now editable', edited_by: 'm2', edited_at_ms: 999 })
  assert.equal(ok, true, 'editing must work immediately after migration')
  d.db.close()
  cleanup(p)
})

test('word_filters: insert, list, and get by id, scoped to guild', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const id1 = d.insertWordFilter({ guild_id: 'g1', pattern: 'badword1', flags: 'i', label: 'slur 1', added_by: 'm1', created_at_ms: 1000 })
  const id2 = d.insertWordFilter({ guild_id: 'g1', pattern: 'badword2', flags: 'iu', label: 'slur 2', added_by: 'm1', created_at_ms: 2000 })
  d.insertWordFilter({ guild_id: 'g2', pattern: 'other', flags: 'i', label: 'unrelated guild', added_by: 'm2', created_at_ms: 3000 })

  const rows = d.listWordFiltersForGuild.all('g1') as any[]
  assert.equal(rows.length, 2, 'only g1\'s filters, not g2\'s')
  assert.deepEqual(rows.map((r) => r.id).sort(), [id1, id2].sort())

  const found = d.getWordFilterById.get(id1, 'g1') as any
  assert.equal(found.label, 'slur 1')
  assert.equal(found.flags, 'i')

  assert.equal(d.getWordFilterById.get(id1, 'g2'), undefined, 'a filter from g1 must not be fetchable under g2')
  d.db.close()
  cleanup(p)
})

test('word_filters: deleteWordFilterById is scoped to guild', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const id = d.insertWordFilter({ guild_id: 'g1', pattern: 'x', flags: 'i', label: 'x', added_by: 'm', created_at_ms: 1 })

  const wrongGuildDelete = d.deleteWordFilterById(id, 'g2')
  assert.equal(wrongGuildDelete, false, 'deleting under the wrong guild must fail and change nothing')
  assert.ok(d.getWordFilterById.get(id, 'g1'), 'the filter must still exist')

  const rightGuildDelete = d.deleteWordFilterById(id, 'g1')
  assert.equal(rightGuildDelete, true)
  assert.equal(d.getWordFilterById.get(id, 'g1'), undefined)
  d.db.close()
  cleanup(p)
})

test('word_filters: deleting a nonexistent id returns false', () => {
  const p = tempDbPath()
  const d = initDb(p)
  assert.equal(d.deleteWordFilterById(999, 'g1'), false)
  d.db.close()
  cleanup(p)
})

test('guild_settings: word_filter_enabled defaults to off', () => {
  const p = tempDbPath()
  const d = initDb(p)
  assert.equal(d.getGuildSettings('g1').word_filter_enabled, 0)
  d.updateGuildSettings('g1', { word_filter_enabled: 1 })
  assert.equal(d.getGuildSettings('g1').word_filter_enabled, 1)
  d.db.close()
  cleanup(p)
})

test('migration: a database from before word_filters/word_filter_enabled existed upgrades in place', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE guild_settings (
      guild_id TEXT PRIMARY KEY, log_channel_id TEXT,
      antiscam_enabled INTEGER NOT NULL DEFAULT 1, antiscam_action TEXT NOT NULL DEFAULT 'ban',
      antiscam_dm_before_action INTEGER NOT NULL DEFAULT 1,
      antiscam_phash_distance_max INTEGER NOT NULL DEFAULT 10,
      antiscam_ocr_score_min INTEGER NOT NULL DEFAULT 60,
      invite_filter_enabled INTEGER NOT NULL DEFAULT 0, mention_limit INTEGER NOT NULL DEFAULT 0,
      join_gate_enabled INTEGER NOT NULL DEFAULT 0, join_gate_min_age_days INTEGER NOT NULL DEFAULT 7,
      join_gate_burst INTEGER NOT NULL DEFAULT 5, join_gate_window_seconds INTEGER NOT NULL DEFAULT 60,
      join_gate_action TEXT NOT NULL DEFAULT 'alert', updated_at_ms INTEGER NOT NULL);
  `)
  legacy.prepare(`INSERT INTO guild_settings (guild_id, updated_at_ms) VALUES ('111', 1)`).run()
  legacy.close()

  const d = initDb(p) // must not throw even though word_filters/word_filter_enabled never existed
  assert.equal(d.getGuildSettings('111').word_filter_enabled, 0, 'new column gets its default')
  const id = d.insertWordFilter({ guild_id: '111', pattern: 'x', flags: 'i', label: 'x', added_by: 'm', created_at_ms: 1 })
  assert.ok(d.getWordFilterById.get(id, '111'), 'the new table works immediately after migration')
  d.db.close()
  cleanup(p)
})

test('deleteWarn removes exactly one warning and returns what it removed', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const base = { guild_id: 'g1', moderator_id: 'mod1', kind: 'manual', created_at_ms: 1_700_000_000_000 }
  d.insertWarn.run({ ...base, user_id: 'u1', reason: 'first' })
  d.insertWarn.run({ ...base, user_id: 'u1', reason: 'second' })
  d.insertWarn.run({ ...base, user_id: 'u2', reason: 'other user' })
  const rows = d.listWarns.all('g1', 'u1', 10) as Array<{ id: number; reason: string }>
  const target = rows.find((r) => r.reason === 'first')!

  const removed = d.deleteWarn.get('mod2', 5000, target.id, 'g1') as any
  assert.deepEqual(removed, { user_id: 'u1', moderator_id: 'mod1', reason: 'first', created_at_ms: 1_700_000_000_000 })
  assert.equal((d.countWarns.get('g1', 'u1') as any).count, 1)
  assert.equal((d.countWarns.get('g1', 'u2') as any).count, 1)
  assert.deepEqual((d.listWarns.all('g1', 'u1', 10) as any[]).map((r) => r.reason), ['second'])
  assert.deepEqual(d.db.prepare('SELECT removed_by, removed_at_ms FROM warns WHERE id = ?').get(target.id), { removed_by: 'mod2', removed_at_ms: 5000 }, 'the row is kept and says who removed it')
  d.db.close()
  cleanup(p)
})

test('deleteWarn is scoped to the guild, so another server cannot remove a warning by id', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.insertWarn.run({ guild_id: 'g1', user_id: 'u1', moderator_id: 'mod1', reason: 'keep me', kind: 'manual', created_at_ms: 1 })
  const id = (d.listWarns.all('g1', 'u1', 10) as any[])[0].id
  assert.equal(d.deleteWarn.get('mod2', 2, id, 'g2'), undefined)
  assert.equal((d.countWarns.get('g1', 'u1') as any).count, 1)
  d.db.close()
  cleanup(p)
})

test('deleteWarn returns nothing for an unknown id and for an id that was already removed', () => {
  const p = tempDbPath()
  const d = initDb(p)
  assert.equal(d.deleteWarn.get('mod2', 1, 9999, 'g1'), undefined)
  d.insertWarn.run({ guild_id: 'g1', user_id: 'u1', moderator_id: 'mod1', reason: null, kind: 'manual', created_at_ms: 1 })
  const id = (d.listWarns.all('g1', 'u1', 10) as any[])[0].id
  assert.equal((d.deleteWarn.get('mod2', 1, id, 'g1') as any).reason, null)
  assert.equal(d.deleteWarn.get('mod2', 2, id, 'g1'), undefined)
  d.db.close()
  cleanup(p)
})

test('clearWarns hides a user\'s warnings but keeps the rows and who cleared them', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const base = { guild_id: 'g1', moderator_id: 'mod1', kind: 'manual', created_at_ms: 1 }
  d.insertWarn.run({ ...base, user_id: 'u1', reason: 'a' })
  d.insertWarn.run({ ...base, user_id: 'u1', reason: 'b' })
  d.insertWarn.run({ ...base, user_id: 'u2', reason: 'c' })

  assert.equal(d.clearWarns.run('mod2', 9, 'g1', 'u1').changes, 2)
  assert.equal(d.clearWarns.run('mod3', 10, 'g1', 'u1').changes, 0, 'rows that were already cleared are left as they were')
  assert.equal((d.countWarns.get('g1', 'u1') as any).count, 0)
  assert.equal((d.countWarns.get('g1', 'u2') as any).count, 1)
  assert.deepEqual(d.db.prepare('SELECT removed_by, removed_at_ms FROM warns WHERE user_id = ?').all('u1'), [
    { removed_by: 'mod2', removed_at_ms: 9 },
    { removed_by: 'mod2', removed_at_ms: 9 },
  ])
  d.db.close()
  cleanup(p)
})

test('migration: older warns gain kind and soft delete, automatic ones are recognised, and a snapshot is taken first', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE warns (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL, reason TEXT, created_at_ms INTEGER NOT NULL
    );
  `)
  const add = legacy.prepare('INSERT INTO warns (guild_id, user_id, moderator_id, reason, created_at_ms) VALUES (?, ?, ?, ?, ?)')
  add.run('g1', 'u1', 'bot', 'Word filter: banned word (filter #3, slurs 1)', 1)
  add.run('g1', 'u1', 'mod1', 'Spamming', 2)
  add.run('g1', 'u1', 'mod1', 'Word filter note typed by a mod', 3)
  legacy.close()

  const d = initDb(p)
  const rows = d.db.prepare('SELECT kind, removed_by, removed_at_ms FROM warns ORDER BY id').all() as any[]
  assert.deepEqual(rows.map((r) => r.kind), ['wordfilter', 'manual', 'manual'])
  assert.ok(rows.every((r) => r.removed_by === null && r.removed_at_ms === null))
  assert.equal((d.countWarns.get('g1', 'u1') as any).count, 3)

  const snapshots = fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`${path.basename(p)}.premigrate-`))
  assert.equal(snapshots.length, 1)
  const snap = new Database(path.join(os.tmpdir(), snapshots[0]), { readonly: true })
  const cols = (snap.prepare('PRAGMA table_info(warns)').all() as Array<{ name: string }>).map((c) => c.name)
  assert.equal(cols.includes('kind'), false, 'the snapshot is the database as it was before the migration')
  assert.equal(snap.prepare('SELECT COUNT(*) FROM warns').pluck().get(), 3)
  snap.close()
  d.db.close()
  cleanup(p)
})

test('a brand new database takes no pre-migration snapshot', () => {
  const p = tempDbPath()
  const d = initDb(p)
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`${path.basename(p)}.premigrate-`)), [])
  d.db.close()
  cleanup(p)
})

test('updateGuildSettings accepts any column the table has, so a new setting needs no second list', () => {
  const p = tempDbPath()
  const first = initDb(p)
  first.db.exec('ALTER TABLE guild_settings ADD COLUMN future_flag INTEGER NOT NULL DEFAULT 0')
  first.db.close()

  const d = initDb(p)
  d.updateGuildSettings('g1', { future_flag: 1 } as any)
  assert.equal((d.getGuildSettings('g1') as any).future_flag, 1)
  d.db.close()
  cleanup(p)
})

test('new servers start with the spam guard and mod action limit off, and both can be set', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const fresh = d.getGuildSettings('g1')
  assert.deepEqual([fresh.spam_filter_enabled, fresh.mod_action_limit], [0, 0])
  d.updateGuildSettings('g1', { spam_filter_enabled: 1, mod_action_limit: 8 })
  const updated = d.getGuildSettings('g1')
  assert.deepEqual([updated.spam_filter_enabled, updated.mod_action_limit], [1, 8])
  d.db.close()
  cleanup(p)
})

test('migration: servers saved before the spam guard existed gain both settings switched off', () => {
  const p = tempDbPath()
  const first = initDb(p)
  first.updateGuildSettings('g1', { log_channel_id: 'c1' })
  first.db.exec('ALTER TABLE guild_settings DROP COLUMN spam_filter_enabled')
  first.db.exec('ALTER TABLE guild_settings DROP COLUMN mod_action_limit')
  first.db.pragma('user_version = 5')
  first.db.close()

  const d = initDb(p)
  const s = d.getGuildSettings('g1')
  assert.deepEqual([s.log_channel_id, s.spam_filter_enabled, s.mod_action_limit], ['c1', 0, 0])
  d.db.close()
  cleanup(p)
})

test('reaction roles: one mapping per message and emoji, replaced instead of duplicated', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const row = (over: Record<string, unknown> = {}) => ({
    guild_id: 'g1',
    channel_id: 'c1',
    message_id: 'm1',
    emoji_key: 'e1',
    emoji_display: 'one',
    role_id: 'r1',
    exclusive: 0,
    created_by: 'u1',
    created_at_ms: 1,
    ...over,
  })
  d.upsertReactionRole.run(row())
  d.upsertReactionRole.run(row({ role_id: 'r2', emoji_display: 'uno', exclusive: 1 }))
  const all = d.listReactionRolesForMessage.all('m1') as any[]
  assert.equal(all.length, 1)
  assert.deepEqual([all[0].role_id, all[0].emoji_display, all[0].exclusive], ['r2', 'uno', 1])
  assert.equal((d.getReactionRole.get('m1', 'e1') as any).role_id, 'r2')
  assert.equal(d.getReactionRole.get('m1', 'nope'), undefined)

  d.upsertReactionRole.run(row({ emoji_key: 'e2', role_id: 'r3' }))
  d.setReactionRoleExclusive.run(1, 'm1')
  assert.deepEqual((d.listReactionRolesForMessage.all('m1') as any[]).map((r) => r.exclusive), [1, 1])
  d.db.close()
  cleanup(p)
})

test('reaction roles: lists and counts are per server, and deletes are scoped and cleaned up by message or role', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const add = (guild: string, message: string, key: string, role: string) =>
    d.upsertReactionRole.run({ guild_id: guild, channel_id: 'c', message_id: message, emoji_key: key, emoji_display: key, role_id: role, exclusive: 0, created_by: 'u', created_at_ms: 1 })
  add('g1', 'm1', 'a', 'r1')
  add('g1', 'm1', 'b', 'r2')
  add('g1', 'm2', 'a', 'r1')
  add('g2', 'm3', 'a', 'r1')

  assert.equal((d.countReactionRolesForGuild.get('g1') as any).n, 3)
  assert.equal((d.listReactionRolesForGuild.all('g2') as any[]).length, 1)
  assert.equal(d.deleteReactionRole.run('g2', 'm1', 'a').changes, 0, 'another server cannot remove it')
  assert.equal(d.deleteReactionRole.run('g1', 'm1', 'a').changes, 1)

  assert.equal(d.deleteReactionRolesForMessage.run('m1').changes, 1)
  assert.equal(d.deleteReactionRolesForRole.run('g1', 'r1').changes, 1, 'a deleted role drops its mappings in that server only')
  assert.equal((d.listReactionRolesForGuild.all('g2') as any[]).length, 1)
  d.db.close()
  cleanup(p)
})

test('reaction roles: a database from before the feature gets its table on open', () => {
  const p = tempDbPath()
  const first = initDb(p)
  first.db.exec('DROP TABLE reaction_roles')
  first.db.close()

  const d = initDb(p)
  d.upsertReactionRole.run({ guild_id: 'g1', channel_id: 'c', message_id: 'm', emoji_key: 'k', emoji_display: 'k', role_id: 'r', exclusive: 0, created_by: 'u', created_at_ms: 1 })
  assert.equal((d.listReactionRolesForGuild.all('g1') as any[]).length, 1)
  d.db.close()
  cleanup(p)
})

test('importDynoData writes cases and warnings together, and a failure leaves neither behind', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const row = (n: number, entry: string | null) => ({ guild_id: 'g1', action_type: 'ban' as const, target_id: `t${n}`, target_tag: 'u', moderator_id: '0', moderator_tag: 'mod', reason: 'r', created_at_ms: n, source: 'import' as const, audit_entry_id: entry })
  const warn = { guild_id: 'g1', user_id: 'u9', moderator_id: '0', reason: '[Dyno] w', created_at_ms: 5 }

  assert.deepEqual(d.importDynoData([row(1, 'dyno:1'), row(2, 'dyno:2')], [warn]), [1, 2])
  assert.equal((d.countWarns.get('g1', 'u9') as any).count, 1)

  assert.throws(() => d.importDynoData([row(3, 'dyno:3'), row(4, 'dyno:1')], [{ ...warn, user_id: 'u8' }]), /UNIQUE/)
  assert.equal(d.getCaseByNumber.get('g1', 3), undefined)
  assert.equal((d.countWarns.get('g1', 'u8') as any).count, 0, 'the warning from the failed batch was rolled back too')
  d.db.close()
  cleanup(p)
})

test('listDynoWarns returns imported warnings, including ones a moderator later removed, and nothing else', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const add = (reason: string) => d.insertWarn.run({ guild_id: 'g1', user_id: 'u1', moderator_id: 'm', reason, kind: 'manual', created_at_ms: 1 })
  add('[Dyno #4] imported')
  add('[Dyno] also imported')
  add('an ordinary warning')
  d.clearWarns.run('mod', 9, 'g1', 'u1')
  const listed = d.listDynoWarns.all('g1') as any[]
  assert.deepEqual(listed.map((w) => w.reason).sort(), ['[Dyno #4] imported', '[Dyno] also imported'])
  assert.deepEqual(d.listDynoWarns.all('g2'), [])
  d.db.close()
  cleanup(p)
})

test('a dyno log imported twice through the real database adds nothing the second time', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const U1 = '100000000000000001'
  const U2 = '100000000000000002'
  const U3 = '100000000000000003'
  const text = [
    ['Time', 'Case #', 'Action', 'User ID', 'Username', 'Moderator', 'Reason'].join('\t'),
    ['Fri, Nov 20, 2026 1:54 PM', '3', 'Warn', U3, 'c', 'modone', 'be nice'].join('\t'),
    ['Thu, Oct 8, 2026 9:29 AM', '2', 'Kick', U2, 'b', 'modtwo', ''].join('\t'),
    ['Thu, Oct 8, 2026 9:20 AM', '1', 'Ban', U1, 'a', 'modone', 'Scam links'].join('\t'),
    ['Thu, Oct 8, 2026 9:21 AM', '4', 'Mute', U1, 'a', 'modone', 'loud'].join('\t'),
  ].join('\n')

  const run = () => {
    const parsed = parseDynoLog(text)
    assert.ok(!('error' in parsed))
    const plan = planDynoImport({
      guildId: 'g1',
      rows: parsed.rows,
      invalid: parsed.invalid,
      existingCases: d.listCaseFingerprints.all('g1') as any,
      existingWarns: d.listDynoWarns.all('g1') as any,
      now: 5_000_000,
    })
    d.importDynoData(plan.cases, plan.warns.map((w) => ({ ...w, guild_id: 'g1' })))
    return plan
  }

  const first = run()
  assert.deepEqual([first.cases.length, first.warns.length, first.skippedExisting, first.skippedActions], [2, 1, 0, { mute: 1 }])
  assert.deepEqual((d.listCasesForUser.all('g1', U1, 10) as any[]).map((c) => [c.case_number, c.action_type, c.reason]), [[1, 'ban', '[Dyno #1] Scam links']])
  assert.equal((d.countWarns.get('g1', U3) as any).count, 1)

  const second = run()
  assert.deepEqual([second.cases.length, second.warns.length, second.skippedExisting], [0, 0, 3])
  assert.equal((d.countWarns.get('g1', U3) as any).count, 1)
  d.db.close()
  cleanup(p)
})

test('mod cases default to the bot as their source and record where others came from', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const base = { guild_id: 'g1', action_type: 'ban' as const, target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 1 }
  const n1 = d.createModCase({ ...base, target_id: 't1' })
  const n2 = d.createModCase({ ...base, target_id: 't2', source: 'audit', audit_entry_id: 'e1' })
  assert.deepEqual([n1, n2], [1, 2])
  assert.equal((d.getCaseByNumber.get('g1', 1) as any).source, 'bot')
  assert.equal((d.getCaseByNumber.get('g1', 1) as any).audit_entry_id, null)
  assert.equal((d.getCaseByNumber.get('g1', 2) as any).source, 'audit')
  d.db.close()
  cleanup(p)
})

test('an audit entry can only become one case per server', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const base = { action_type: 'kick' as const, target_id: 't', target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 1, source: 'audit' as const, audit_entry_id: 'same' }
  d.createModCase({ ...base, guild_id: 'g1' })
  assert.throws(() => d.createModCase({ ...base, guild_id: 'g1' }), /UNIQUE/)
  assert.doesNotThrow(() => d.createModCase({ ...base, guild_id: 'g2' }))
  assert.equal(d.hasAuditEntry('g1', 'same'), true)
  assert.equal(d.hasAuditEntry('g1', 'other'), false)
  assert.equal(d.hasAuditEntry('g3', 'same'), false)
  d.db.close()
  cleanup(p)
})

test('createModCases numbers sequentially and is all-or-nothing', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const row = (n: number, entry: string | null) => ({ guild_id: 'g1', action_type: 'ban' as const, target_id: `t${n}`, target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: n, source: 'import' as const, audit_entry_id: entry })
  assert.deepEqual(d.createModCases([row(1, 'a'), row(2, 'b'), row(3, null)]), [1, 2, 3])
  assert.throws(() => d.createModCases([row(4, 'c'), row(5, 'a')]), /UNIQUE/)
  assert.equal(d.getCaseByNumber.get('g1', 4), undefined, 'the first row of the failed batch was rolled back')
  assert.equal(d.createModCase(row(6, null)), 4, 'numbering carries on without a gap')
  d.db.close()
  cleanup(p)
})

test('listCaseFingerprints returns what an import needs to avoid duplicates', () => {
  const p = tempDbPath()
  const d = initDb(p)
  d.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 't1', target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 1, audit_entry_id: 'e9', source: 'audit' })
  d.createModCase({ guild_id: 'g2', action_type: 'kick', target_id: 't2', target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 1 })
  assert.deepEqual(d.listCaseFingerprints.all('g1'), [{ target_id: 't1', action_type: 'ban', audit_entry_id: 'e9' }])
  d.db.close()
  cleanup(p)
})

test('an older database without the new case columns is migrated and keeps its cases', () => {
  const p = tempDbPath()
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE mod_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, case_number INTEGER NOT NULL, action_type TEXT NOT NULL,
      target_id TEXT NOT NULL, target_tag TEXT NOT NULL, moderator_id TEXT NOT NULL, moderator_tag TEXT NOT NULL,
      reason TEXT NOT NULL, created_at_ms INTEGER NOT NULL, edited_by TEXT, edited_at_ms INTEGER
    );
    CREATE UNIQUE INDEX idx_mod_cases_guild_number ON mod_cases (guild_id, case_number);
  `)
  legacy.prepare(`INSERT INTO mod_cases (guild_id, case_number, action_type, target_id, target_tag, moderator_id, moderator_tag, reason, created_at_ms) VALUES ('g1', 1, 'ban', 't1', 'u', 'm', 'mod', 'old case', 5)`).run()
  legacy.close()

  const d = initDb(p)
  const old = d.getCaseByNumber.get('g1', 1) as any
  assert.equal(old.reason, 'old case')
  assert.equal(old.source, 'bot')
  assert.equal(old.audit_entry_id, null)
  assert.equal(d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 't2', target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 6, source: 'audit', audit_entry_id: 'x' }), 2)
  assert.throws(() => d.createModCase({ guild_id: 'g1', action_type: 'kick', target_id: 't3', target_tag: 'u', moderator_id: 'm', moderator_tag: 'mod', reason: 'r', created_at_ms: 7, source: 'audit', audit_entry_id: 'x' }), /UNIQUE/)
  d.db.close()
  cleanup(p)
})

test('countCases and listCasesPage filter by user and action and page newest first', () => {
  const p = tempDbPath()
  const d = initDb(p)
  const mk = (guild: string, target: string, action: 'ban' | 'kick', n: number) =>
    d.createModCase({ guild_id: guild, action_type: action, target_id: target, target_tag: `u${target}`, moderator_id: 'm', moderator_tag: 'mod', reason: `r${n}`, created_at_ms: n })
  for (let i = 1; i <= 23; i++) mk('g1', i % 2 ? 'odd' : 'even', i % 3 === 0 ? 'kick' : 'ban', i)
  mk('g2', 'odd', 'ban', 100)

  const q = (target_id: string | null, action_type: string | null) => ({ guild_id: 'g1', target_id, action_type })
  const count = (t: string | null, a: string | null) => (d.countCases.get(q(t, a)) as any).n
  assert.deepEqual([count(null, null), count('odd', null), count(null, 'kick'), count('odd', 'kick'), count('nobody', null)], [23, 12, 7, 4, 0])

  const page = (offset: number, t: string | null = null, a: string | null = null) =>
    (d.listCasesPage.all({ ...q(t, a), limit: 10, offset }) as any[]).map((r) => r.case_number)
  assert.deepEqual(page(0), [23, 22, 21, 20, 19, 18, 17, 16, 15, 14])
  assert.deepEqual(page(10), [13, 12, 11, 10, 9, 8, 7, 6, 5, 4])
  assert.deepEqual(page(20), [3, 2, 1])
  assert.deepEqual(page(0, null, 'kick'), [21, 18, 15, 12, 9, 6, 3])
  assert.deepEqual(page(0, 'even', 'kick'), [18, 12, 6])
  assert.equal(page(0).includes(100), false, 'other servers never leak in')
  d.db.close()
  cleanup(p)
})