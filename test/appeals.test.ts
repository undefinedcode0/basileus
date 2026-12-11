import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { PermissionFlagsBits } from 'discord.js'
import { initDb } from '../src/db.js'
import {
  APPEAL_APPROVED_DM,
  APPEAL_OFFER_DM,
  APPEAL_REJECTED_DM,
  APPEAL_TEXT_MAX,
  APPEAL_WINDOW_DAYS,
  APPEAL_WINDOW_MS,
  appealCustomId,
  appealStatusText,
  buildRejectModal,
  buildReviewButtons,
  buildReviewEmbed,
  isAppealOpen,
  parseAppealCustomId,
  permissionForAction,
  type AppealRow,
} from '../src/appeals.js'

const baseRow = (over: Partial<AppealRow> = {}): AppealRow => ({
  id: 12,
  guild_id: 'g1',
  user_id: 'u1',
  action: 'ban',
  action_reason: 'spamming',
  moderator_id: 'm1',
  case_number: 7,
  status: 'submitted',
  appeal_text: 'it was a mistake',
  created_at_ms: 1_000_000,
  submitted_at_ms: 2_000_000,
  review_channel_id: null,
  review_message_id: null,
  resolved_by: null,
  resolved_at_ms: null,
  resolution_note: null,
  invite_url: null,
  ...over,
})

test('custom ids round trip and reject anything that is not ours', () => {
  for (const kind of ['approve', 'reject', 'rejectmodal'] as const) {
    assert.deepEqual(parseAppealCustomId(appealCustomId(kind, 4821)), { kind, id: 4821 })
  }
  for (const bad of ['appeal:approve:abc', 'appeal:delete:1', 'cases:1', 'appeal:approve:', 'appeal:approve:1:2', 'xappeal:approve:1']) {
    assert.equal(parseAppealCustomId(bad), null, bad)
  }
  assert.ok(appealCustomId('rejectmodal', 999_999_999_999).length <= 100)
})

test('an appeal is open only while offered and inside the window', () => {
  const now = 10 * APPEAL_WINDOW_MS
  assert.equal(isAppealOpen({ status: 'offered', created_at_ms: now - 1000 }, now), true)
  assert.equal(isAppealOpen({ status: 'offered', created_at_ms: now - APPEAL_WINDOW_MS - 1 }, now), false)
  for (const status of ['submitted', 'approved', 'rejected'] as const) {
    assert.equal(isAppealOpen({ status, created_at_ms: now }, now), false, status)
  }
})

test('the DM that offers an appeal carries the id, the invite and the command', () => {
  const text = APPEAL_OFFER_DM(42, 'https://discord.gg/abc123')
  assert.ok(text.includes('**42**'))
  assert.ok(text.includes('https://discord.gg/abc123'))
  assert.ok(text.includes('/appeal submit'))
  assert.ok(text.includes(`${APPEAL_WINDOW_DAYS} days`))
})

test('the decision DMs name the server and handle a missing invite or note', () => {
  assert.ok(APPEAL_APPROVED_DM('Cool', 'https://discord.gg/x').includes('https://discord.gg/x'))
  assert.ok(APPEAL_APPROVED_DM('Cool', null).includes('moderator will send you an invite'))
  assert.ok(APPEAL_REJECTED_DM('Cool', 'not this time').includes('not this time'))
  assert.equal(APPEAL_REJECTED_DM('Cool', null).includes('Moderator note'), false)
})

test('status text covers every state, including an expired offer and the rejoin invite', () => {
  const now = 3 * APPEAL_WINDOW_MS
  assert.match(appealStatusText(baseRow({ status: 'offered', created_at_ms: now - 1000 }), now), /open/)
  assert.match(appealStatusText(baseRow({ status: 'offered', created_at_ms: 0 }), now), /expired/)
  assert.match(appealStatusText(baseRow({ status: 'submitted' }), now), /waiting/)
  assert.ok(appealStatusText(baseRow({ status: 'approved', invite_url: 'https://discord.gg/z' }), now).includes('https://discord.gg/z'))
  assert.match(appealStatusText(baseRow({ status: 'approved' }), now), /Ask a moderator/)
  assert.ok(appealStatusText(baseRow({ status: 'rejected', resolution_note: 'no' }), now).includes('no'))
})

test('the review embed shows the case, the reasons and the buttons are wired to the appeal id', () => {
  const data = buildReviewEmbed(baseRow(), { userTag: 'someone' }).toJSON()
  assert.match(data.title ?? '', /Appeal #12 - Ban \(Case #7\)/)
  const names = (data.fields ?? []).map((f) => f.name)
  assert.deepEqual(names, ['User', 'Actioned by', 'Original reason', 'Appeal', '\u200b'])
  const row = buildReviewButtons(12).toJSON()
  assert.deepEqual(row.components.map((c: any) => c.custom_id), ['appeal:approve:12', 'appeal:reject:12'])
})

test('the review embed time line shows when the appeal was submitted, not when it was sent', () => {
  const fields = buildReviewEmbed(baseRow(), { userTag: 'someone' }).toJSON().fields ?? []
  assert.equal(fields[fields.length - 1]!.value, '-# <t:2000:f>')
  const noSubmit = buildReviewEmbed(baseRow({ submitted_at_ms: null }), { userTag: 'someone' }).toJSON().fields ?? []
  assert.equal(noSubmit[noSubmit.length - 1]!.value, '-# <t:1000:f>')
})

test('long appeal text is cut to fit an embed field', () => {
  const data = buildReviewEmbed(baseRow({ appeal_text: 'x'.repeat(5000), action_reason: 'y'.repeat(5000) }), { userTag: 't' }).toJSON()
  for (const f of data.fields ?? []) assert.ok(f.value.length <= 1024, f.name)
  assert.ok((data.fields ?? []).find((f) => f.name === 'Appeal')!.value.length <= APPEAL_TEXT_MAX)
})

test('a decided appeal shows who decided, the note, and whether the DM and invite went through', () => {
  const approved = buildReviewEmbed(
    baseRow({ status: 'approved', resolved_by: 'm2', resolved_at_ms: 3_000_000, invite_url: 'https://discord.gg/z' }),
    { userTag: 't', dmDelivered: false },
  ).toJSON()
  const get = (name: string) => (approved.fields ?? []).find((f) => f.name === name)?.value
  assert.match(get('Approved') ?? '', /<@m2>/)
  assert.match(get('Invite') ?? '', /created/i)
  assert.match(get('DM') ?? '', /Not delivered/)

  const rejected = buildReviewEmbed(
    baseRow({ status: 'rejected', resolved_by: 'm2', resolution_note: 'try later' }),
    { userTag: 't', dmDelivered: true },
  ).toJSON()
  const names = (rejected.fields ?? []).map((f) => f.name)
  assert.ok(names.includes('Rejected') && names.includes('Note') && !names.includes('Invite'))
})

test('the reject modal has one optional note input with a length cap', () => {
  const modal = buildRejectModal(12).toJSON()
  assert.equal(modal.custom_id, 'appeal:rejectmodal:12')
  assert.ok(modal.title.length <= 45)
  const input = (modal.components[0] as any).components[0]
  assert.equal(input.custom_id, 'note')
  assert.equal(input.required, false)
  assert.ok(input.max_length <= 4000)
})

test('reviewing needs the same permission as the original action', () => {
  assert.equal(permissionForAction('ban'), PermissionFlagsBits.BanMembers)
  assert.equal(permissionForAction('kick'), PermissionFlagsBits.KickMembers)
})

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-appeals-'))
  return { d: initDb(path.join(dir, 'a.sqlite')), dir }
}

const newAppeal = (d: ReturnType<typeof initDb>, over: Record<string, unknown> = {}) =>
  d.insertAppeal({ guild_id: 'g1', user_id: 'u1', action: 'ban', action_reason: 'spam', moderator_id: 'm1', created_at_ms: 1000, ...over } as any)

test('an appeal moves offered to submitted to approved, and each step only works from the right state', () => {
  const { d, dir } = freshDb()
  const id = newAppeal(d)
  assert.equal((d.getAppeal.get(id) as AppealRow).status, 'offered')

  assert.equal(d.resolveAppeal.run({ id, status: 'approved', by: 'm2', now: 5, note: null }).changes, 0)
  assert.equal(d.submitAppeal.run({ id, text: 'sorry', now: 2000 }).changes, 1)
  assert.equal(d.submitAppeal.run({ id, text: 'again', now: 2001 }).changes, 0)

  assert.equal(d.resolveAppeal.run({ id, status: 'approved', by: 'm2', now: 3000, note: null }).changes, 1)
  assert.equal(d.resolveAppeal.run({ id, status: 'rejected', by: 'm3', now: 3001, note: 'late' }).changes, 0)

  const row = d.getAppeal.get(id) as AppealRow
  assert.deepEqual([row.status, row.appeal_text, row.resolved_by], ['approved', 'sorry', 'm2'])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a claimed appeal can be put back when the unban fails, and only from the status it was claimed with', () => {
  const { d, dir } = freshDb()
  const id = newAppeal(d)
  d.submitAppeal.run({ id, text: 'sorry', now: 2000 })
  d.resolveAppeal.run({ id, status: 'approved', by: 'm2', now: 3000, note: null })

  assert.equal(d.revertAppeal.run(id, 'rejected').changes, 0)
  assert.equal(d.revertAppeal.run(id, 'approved').changes, 1)
  const row = d.getAppeal.get(id) as AppealRow
  assert.deepEqual([row.status, row.resolved_by, row.resolved_at_ms], ['submitted', null, null])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('only open appeals inside the window are listed for a user, newest first', () => {
  const { d, dir } = freshDb()
  const old = newAppeal(d, { created_at_ms: 100 })
  const recent = newAppeal(d, { created_at_ms: 5000 })
  const submitted = newAppeal(d, { created_at_ms: 6000 })
  d.submitAppeal.run({ id: submitted, text: 'x', now: 7000 })
  newAppeal(d, { user_id: 'someone-else', created_at_ms: 5000 })

  const open = (d.listOpenAppealsForUser.all('u1', 1000) as AppealRow[]).map((r) => r.id)
  assert.deepEqual(open, [recent])
  assert.ok(!open.includes(old))
  assert.equal((d.listAppealsForUser.all('u1', 10) as AppealRow[]).length, 3)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('deleteAppeal only removes an offer nobody has acted on', () => {
  const { d, dir } = freshDb()
  const offered = newAppeal(d)
  const submitted = newAppeal(d)
  d.submitAppeal.run({ id: submitted, text: 'x', now: 5 })
  assert.equal(d.deleteAppeal.run(offered).changes, 1)
  assert.equal(d.deleteAppeal.run(submitted).changes, 0)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('case number, review message and invite are stored on the appeal', () => {
  const { d, dir } = freshDb()
  const id = newAppeal(d)
  d.setAppealCase.run(31, id)
  d.setAppealReviewMessage.run('chan', 'msg', id)
  d.setAppealInvite.run('https://discord.gg/z', id)
  const row = d.getAppeal.get(id) as AppealRow
  assert.deepEqual([row.case_number, row.review_channel_id, row.review_message_id, row.invite_url], [31, 'chan', 'msg', 'https://discord.gg/z'])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the appeals server settings save, read back and clear', () => {
  const { d, dir } = freshDb()
  assert.equal(d.getGuildSettings('g1').appeal_guild_id, null)
  d.updateGuildSettings('g1', { appeal_guild_id: 'appeals', appeal_invite_code: 'abc123' })
  const s = d.getGuildSettings('g1')
  assert.deepEqual([s.appeal_guild_id, s.appeal_invite_code], ['appeals', 'abc123'])
  d.updateGuildSettings('g1', { appeal_guild_id: null, appeal_invite_code: null })
  assert.equal(d.getGuildSettings('g1').appeal_guild_id, null)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a database from before appeals gets the two settings columns and the appeals table', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-appeals-legacy-'))
  const p = path.join(dir, 'a.sqlite')
  const legacy = new Database(p)
  legacy.exec(`
    CREATE TABLE guild_settings (guild_id TEXT PRIMARY KEY, log_channel_id TEXT, updated_at_ms INTEGER NOT NULL);
    INSERT INTO guild_settings (guild_id, log_channel_id, updated_at_ms) VALUES ('g1', 'c1', 1);
  `)
  legacy.close()

  const d = initDb(p)
  const cols = (d.db.prepare('PRAGMA table_info(guild_settings)').all() as Array<{ name: string }>).map((c) => c.name)
  assert.ok(cols.includes('appeal_guild_id') && cols.includes('appeal_invite_code'))
  assert.equal(d.getGuildSettings('g1').log_channel_id, 'c1')
  assert.ok(d.db.prepare(`SELECT name FROM sqlite_master WHERE name = 'appeals'`).get())
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
