import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Colors } from 'discord.js'
import { initDb } from '../src/db.js'
import { voteMuteCommand } from '../src/commands.js'
import { parseEmojiInput } from '../src/reactionroles.js'
import {
  DEFAULT_GREEN_EMOJI,
  DEFAULT_RED_EMOJI,
  VOTE_MESSAGE_MAX_AGE_MS,
  type VoteMuteRow,
  buildVoteMuteButtons,
  buildVoteMuteEmbed,
  isMessageVotable,
  muteMinutesOf,
  parseVoteMuteCustomId,
  resolveVoteEmojis,
  tallyBallots,
  thresholdReached,
  voteMuteCustomId,
  voterIneligibility,
} from '../src/votemute.js'

const NOW = 1_800_000_000_000

function row(over: Partial<VoteMuteRow> = {}): VoteMuteRow {
  return {
    id: 7,
    guild_id: 'g1',
    channel_id: 'c1',
    message_id: 'm1',
    target_id: 't1',
    target_tag: 'troll',
    content: 'free nitro https://evil.example/x',
    red_voters: JSON.stringify(['a', 'b', 'c']),
    green_voters: JSON.stringify(['d']),
    status: 'pending',
    created_at_ms: NOW,
    ends_at_ms: NOW + 10 * 60_000,
    resolved_by: null,
    resolved_at_ms: null,
    review_channel_id: null,
    review_message_id: null,
    ...over,
  }
}

const emojis = resolveVoteEmojis({ votemute_red_emoji: null, votemute_green_emoji: null })

test('the default vote emojis exist as emoji and are different from each other', () => {
  const red = parseEmojiInput(DEFAULT_RED_EMOJI)
  const green = parseEmojiInput(DEFAULT_GREEN_EMOJI)
  assert.ok(red && green)
  assert.notEqual(red.key, green.key)
  assert.deepEqual([emojis.red.react, emojis.green.react], [DEFAULT_RED_EMOJI, DEFAULT_GREEN_EMOJI])
})

test('custom emojis can replace the defaults, and a stored value that stops parsing falls back instead of disabling voting', () => {
  const custom = resolveVoteEmojis({ votemute_red_emoji: '<:redflag:123456789012345678>', votemute_green_emoji: '<a:greenflag:223456789012345678>' })
  assert.deepEqual([custom.red.key, custom.green.key], ['123456789012345678', '223456789012345678'])
  assert.equal(custom.red.custom, true)
  const broken = resolveVoteEmojis({ votemute_red_emoji: 'not an emoji', votemute_green_emoji: '' })
  assert.deepEqual([broken.red.react, broken.green.react], [DEFAULT_RED_EMOJI, DEFAULT_GREEN_EMOJI])
})

test('ballots are split by side', () => {
  assert.deepEqual(
    tallyBallots([
      { user_id: 'a', vote: 'red' },
      { user_id: 'b', vote: 'green' },
      { user_id: 'c', vote: 'red' },
    ]),
    { red: ['a', 'c'], green: ['b'] },
  )
  assert.deepEqual(tallyBallots([]), { red: [], green: [] })
})

test('a mute needs the threshold and twice as many mute votes as keep votes', () => {
  const cases: Array<[number, number, number, boolean]> = [
    [5, 0, 5, true],
    [4, 0, 5, false],
    [5, 2, 5, true],
    [5, 3, 5, false],
    [6, 3, 5, true],
    [10, 5, 5, true],
    [10, 6, 5, false],
    [3, 0, 3, true],
    [2, 0, 3, false],
    [0, 0, 3, false],
  ]
  for (const [red, green, threshold, expected] of cases) {
    assert.equal(thresholdReached(red, green, threshold), expected, `${red} red, ${green} green, threshold ${threshold}`)
  }
})

test('who may vote: no bots, not the author, and a minimum time in the server', () => {
  const base = { isBot: false, voterId: 'v', targetId: 't', joinedAtMs: NOW - 25 * 3_600_000, now: NOW, minMemberHours: 24 }
  assert.equal(voterIneligibility(base), null)
  assert.ok(voterIneligibility({ ...base, isBot: true }))
  assert.ok(voterIneligibility({ ...base, voterId: 't' }))
  assert.ok(voterIneligibility({ ...base, joinedAtMs: NOW - 3_600_000 }))
  assert.equal(voterIneligibility({ ...base, joinedAtMs: NOW - 24 * 3_600_000 }), null, 'exactly the minimum is enough')
  assert.ok(voterIneligibility({ ...base, joinedAtMs: NOW - 24 * 3_600_000 + 1 }))
  assert.ok(voterIneligibility({ ...base, joinedAtMs: null }), 'an unknown join time is not trusted when there is a minimum')
  assert.equal(voterIneligibility({ ...base, joinedAtMs: null, minMemberHours: 0 }), null, 'no minimum means join time does not matter')
})

test('only recent messages can be voted on', () => {
  assert.equal(isMessageVotable(NOW - VOTE_MESSAGE_MAX_AGE_MS, NOW), true)
  assert.equal(isMessageVotable(NOW - VOTE_MESSAGE_MAX_AGE_MS - 1, NOW), false)
  assert.equal(isMessageVotable(NOW, NOW), true)
})

test('button ids round trip and anything else is rejected', () => {
  assert.deepEqual(parseVoteMuteCustomId(voteMuteCustomId('uphold', 42)), { kind: 'uphold', id: 42 })
  assert.deepEqual(parseVoteMuteCustomId(voteMuteCustomId('overturn', 7)), { kind: 'overturn', id: 7 })
  for (const bad of ['', 'votemute:uphold', 'votemute:uphold:', 'votemute:ban:1', 'votemute:uphold:1x', 'appeal:approve:1', 'votemute:uphold:1234567890123']) {
    assert.equal(parseVoteMuteCustomId(bad), null, bad)
  }
})

test('the mute length is read back from the row', () => {
  assert.equal(muteMinutesOf(row()), 10)
  assert.equal(muteMinutesOf(row({ ends_at_ms: null })), null)
})

test('a pending vote mute looks like the other review embeds and shows who voted and what was said', () => {
  const json = buildVoteMuteEmbed(row(), { emojis }).toJSON()
  assert.equal(json.title, 'Vote Mute #7 - 10m Timeout')
  assert.equal(json.color, Colors.Yellow)
  const byName = new Map((json.fields ?? []).map((f) => [f.name, f]))
  assert.equal(byName.get('User')?.value, '<@t1> (troll, t1)')
  assert.equal(byName.get('Channel')?.value, '<#c1>')
  assert.equal(byName.get('Votes')?.value, `${DEFAULT_RED_EMOJI} 3 | ${DEFAULT_GREEN_EMOJI} 1`)
  assert.equal(byName.get('Voted to mute (3)')?.value, '<@a> <@b> <@c>')
  assert.equal(byName.get('Voted to keep (1)')?.value, '<@d>')
  assert.match(byName.get('Mute ends')?.value ?? '', /^<t:\d+:R>$/)
  const message = byName.get('Message')?.value ?? ''
  assert.ok(message.startsWith('```') && message.endsWith('```'))
  assert.ok(!/https?:\/\//.test(message), 'links in the quoted message are defanged')
  assert.ok(message.includes('hxxps://evil.example/x'))
  const fields = json.fields ?? []
  const last = fields[fields.length - 1]!
  assert.equal(last.name, '\u200b')
  assert.equal(last.value, `-# <t:${Math.floor(NOW / 1000)}:f>`, 'the time line is the last field and is pinned to when the mute happened')
})

test('settled reviews change colour and say who settled them', () => {
  const upheld = buildVoteMuteEmbed(row({ status: 'upheld', resolved_by: 'mod1', resolved_at_ms: NOW + 1000 }), { emojis, warned: true }).toJSON()
  assert.equal(upheld.color, Colors.Red)
  const upheldFields = new Map((upheld.fields ?? []).map((f) => [f.name, f.value]))
  assert.match(upheldFields.get('Upheld') ?? '', /^by <@mod1> <t:\d+:R>$/)
  assert.equal(upheldFields.get('Warning'), 'Recorded')
  assert.ok(upheldFields.has('Mute ends'))

  const overturned = buildVoteMuteEmbed(row({ status: 'overturned', resolved_by: 'mod2', resolved_at_ms: NOW + 1000 }), { emojis, timeoutLifted: true, dmDelivered: false }).toJSON()
  assert.equal(overturned.color, Colors.Green)
  const overturnedFields = new Map((overturned.fields ?? []).map((f) => [f.name, f.value]))
  assert.match(overturnedFields.get('Overturned') ?? '', /^by <@mod2>/)
  assert.equal(overturnedFields.get('Timeout'), 'Lifted')
  assert.equal(overturnedFields.get('DM'), 'Not delivered')
  assert.ok(!overturnedFields.has('Mute ends'), 'a lifted mute no longer has an end time')
})

test('a paused or failed vote mute says why and is not coloured like a decision', () => {
  const blocked = buildVoteMuteEmbed(row({ status: 'blocked', ends_at_ms: null }), { emojis, reason: 'too many today' }).toJSON()
  assert.equal(blocked.title, 'Vote Mute Paused - #7')
  assert.equal(blocked.color, Colors.Orange)
  assert.ok((blocked.fields ?? []).some((f) => f.name === 'Why' && f.value === 'too many today'))
  const failed = buildVoteMuteEmbed(row({ status: 'failed' }), { emojis, reason: 'no permission' }).toJSON()
  assert.equal(failed.title, 'Vote Mute Failed - #7')
})

test('a long voter list and a long message stay inside discord embed limits', () => {
  const many = Array.from({ length: 200 }, (_, i) => `1234567890123456${String(i).padStart(2, '0')}`)
  const json = buildVoteMuteEmbed(row({ red_voters: JSON.stringify(many), green_voters: JSON.stringify(many), content: 'x'.repeat(5000) }), { emojis }).toJSON()
  const fields = json.fields ?? []
  assert.ok(fields.length <= 25)
  for (const f of fields) {
    assert.ok(f.name.length <= 256, f.name)
    assert.ok(f.value.length <= 1024, `${f.name}: ${f.value.length}`)
  }
  assert.ok((json.title ?? '').length <= 256)
})

test('a pending review has a gray Uphold, a green Overturn and a jump link, and a settled one keeps only the link', () => {
  const pending = buildVoteMuteButtons(row()).toJSON().components as any[]
  assert.deepEqual(pending.map((b) => [b.label, b.style]), [['Uphold', 2], ['Overturn', 3], ['Jump to Context', 5]])
  assert.equal(pending[0].custom_id, 'votemute:uphold:7')
  assert.equal(pending[1].custom_id, 'votemute:overturn:7')
  assert.equal(pending[2].url, 'https://discord.com/channels/g1/c1/m1')
  for (const status of ['upheld', 'overturned', 'blocked', 'failed'] as const) {
    const settled = buildVoteMuteButtons(row({ status })).toJSON().components as any[]
    assert.deepEqual(settled.map((b) => b.label), ['Jump to Context'], status)
  }
})

test('/votemute needs Manage Server and every option stays inside the limits', () => {
  const json = voteMuteCommand.toJSON() as any
  assert.equal(json.default_member_permissions, String(1n << 5n), 'Manage Server')
  assert.ok(json.description.length <= 100)
  const subs = new Map<string, any>(json.options.map((o: any) => [o.name, o]))
  assert.deepEqual([...subs.keys()], ['enable', 'disable', 'status', 'config'])
  assert.deepEqual(
    subs.get('config').options.map((o: any) => [o.name, o.type, !!o.required, o.min_value, o.max_value]),
    [['votes', 4, false, 3, 25], ['minutes', 4, false, 1, 60], ['min_member_hours', 4, false, 0, 720], ['mute_emoji', 3, false, undefined, undefined], ['keep_emoji', 3, false, undefined, undefined]],
  )
  for (const sub of subs.values()) {
    assert.ok(sub.description.length <= 100, sub.name)
    for (const o of sub.options ?? []) assert.ok(o.description.length <= 100, `${sub.name}.${o.name}`)
  }
})

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'votemute-db-'))
  return { dir, file: path.join(dir, 'a.sqlite') }
}

const claim = (over: Record<string, unknown> = {}) => ({
  guild_id: 'g1',
  channel_id: 'c1',
  message_id: 'm1',
  target_id: 't1',
  target_tag: 'troll',
  content: 'hi',
  red_voters: '[]',
  green_voters: '[]',
  status: 'pending',
  created_at_ms: NOW,
  ends_at_ms: NOW + 600_000,
  ...over,
})

test('a fresh database has vote muting off with the documented defaults', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  const s = d.getGuildSettings('g1')
  assert.deepEqual(
    [s.votemute_enabled, s.votemute_threshold, s.votemute_minutes, s.votemute_min_member_hours, s.votemute_red_emoji, s.votemute_green_emoji],
    [0, 5, 10, 24, null, null],
  )
  d.updateGuildSettings('g1', { votemute_enabled: 1, votemute_red_emoji: '<:r:123456789012345678>' })
  assert.deepEqual([d.getGuildSettings('g1').votemute_enabled, d.getGuildSettings('g1').votemute_red_emoji], [1, '<:r:123456789012345678>'])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a v10 database upgrades to the latest schema with a snapshot, keeps its data and gets working vote tables', () => {
  const { dir, file } = tmpDb()
  const first = initDb(file)
  const latest = first.db.pragma('user_version', { simple: true }) as number
  first.updateGuildSettings('g1', { log_channel_id: 'log1', mod_action_limit: 8 })
  first.db.close()
  const raw = new Database(file)
  raw.exec('DROP TABLE vote_mutes')
  raw.exec('DROP TABLE vote_ballots')
  for (const col of ['votemute_enabled', 'votemute_threshold', 'votemute_minutes', 'votemute_min_member_hours', 'votemute_red_emoji', 'votemute_green_emoji']) {
    raw.exec(`ALTER TABLE guild_settings DROP COLUMN ${col}`)
  }
  raw.pragma('user_version = 10')
  raw.close()

  const upgraded = initDb(file)
  assert.equal(upgraded.db.pragma('user_version', { simple: true }), latest)
  assert.ok(fs.readdirSync(dir).some((f) => f.includes(`premigrate-v10-to-v${latest}`)), 'a snapshot of the v10 file is taken first')
  const s = upgraded.getGuildSettings('g1')
  assert.deepEqual([s.log_channel_id, s.mod_action_limit], ['log1', 8], 'existing settings survive')
  assert.deepEqual([s.votemute_enabled, s.votemute_threshold, s.votemute_minutes, s.votemute_min_member_hours], [0, 5, 10, 24])
  assert.equal(upgraded.claimVoteMute.run(claim()).changes, 1, 'the new table works immediately')
  upgraded.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a ballot is one vote per person per message, and removing a vote only removes that side', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  const ballot = (user: string, vote: 'red' | 'green', at = 1) => d.upsertVoteBallot.run({ guild_id: 'g1', message_id: 'm1', user_id: user, vote, created_at_ms: at })
  ballot('a', 'red', 1)
  ballot('b', 'red', 2)
  ballot('a', 'green', 3)
  assert.deepEqual(d.listVoteBallots.all('m1'), [{ user_id: 'b', vote: 'red' }, { user_id: 'a', vote: 'green' }], 'switching sides replaces the old vote')
  assert.equal(d.deleteVoteBallot.run('m1', 'a', 'red').changes, 0, 'taking back a vote you no longer hold does nothing')
  assert.equal(d.deleteVoteBallot.run('m1', 'a', 'green').changes, 1)
  assert.deepEqual(d.listVoteBallots.all('m1'), [{ user_id: 'b', vote: 'red' }])
  assert.throws(() => d.db.prepare(`INSERT INTO vote_ballots VALUES ('g1', 'm2', 'a', 'maybe', 1)`).run(), /CHECK/)
  ballot('c', 'red')
  d.deleteVoteBallotsForMessage.run('m1')
  assert.deepEqual(d.listVoteBallots.all('m1'), [])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('only one claim can win a message, and a review can only be settled once', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  const first = d.claimVoteMute.run(claim())
  assert.equal(first.changes, 1)
  assert.equal(d.claimVoteMute.run(claim({ target_id: 'other' })).changes, 0, 'the same message cannot be claimed twice')
  assert.equal(d.claimVoteMute.run(claim({ message_id: 'm2' })).changes, 1, 'a different message can')
  const id = Number(first.lastInsertRowid)
  assert.deepEqual(d.getVoteMuteForMessage.get('g1', 'm1'), { id, status: 'pending' })
  assert.equal(d.resolveVoteMute.run({ id, status: 'overturned', by: 'mod1', now: NOW + 5 }).changes, 1)
  assert.equal(d.resolveVoteMute.run({ id, status: 'upheld', by: 'mod2', now: NOW + 6 }).changes, 0, 'the second moderator loses')
  const settled = d.getVoteMute.get(id) as VoteMuteRow
  assert.deepEqual([settled.status, settled.resolved_by, settled.resolved_at_ms], ['overturned', 'mod1', NOW + 5])
  d.setVoteMuteReviewMessage.run('log1', 'rev1', id)
  assert.deepEqual([(d.getVoteMute.get(id) as VoteMuteRow).review_channel_id, (d.getVoteMute.get(id) as VoteMuteRow).review_message_id], ['log1', 'rev1'])
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the cooldown and the circuit breaker count real vote mutes only, inside their window', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  d.claimVoteMute.run(claim({ message_id: 'a', created_at_ms: NOW - 10 * 60_000 }))
  d.claimVoteMute.run(claim({ message_id: 'b', target_id: 't2', created_at_ms: NOW - 20 * 60_000, status: 'overturned' }))
  d.claimVoteMute.run(claim({ message_id: 'c', target_id: 't3', created_at_ms: NOW - 5 * 60_000, status: 'blocked' }))
  d.claimVoteMute.run(claim({ message_id: 'd', target_id: 't4', created_at_ms: NOW - 5 * 60_000, status: 'failed' }))
  d.claimVoteMute.run(claim({ message_id: 'e', target_id: 't5', created_at_ms: NOW - 3 * 3_600_000 }))
  d.claimVoteMute.run(claim({ guild_id: 'g2', message_id: 'f', target_id: 't6', created_at_ms: NOW - 1000 }))
  const since = NOW - 3_600_000
  assert.equal((d.countRecentVoteMutes.get('g1', since) as { count: number }).count, 2, 'pending and overturned count, blocked, failed, old and other servers do not')
  assert.ok(d.hasRecentVoteMuteFor.get('g1', 't1', since))
  assert.ok(d.hasRecentVoteMuteFor.get('g1', 't2', since), 'an overturned mute still starts the cooldown')
  assert.equal(d.hasRecentVoteMuteFor.get('g1', 't3', since), undefined, 'a paused one muted nobody')
  assert.equal(d.hasRecentVoteMuteFor.get('g1', 't4', since), undefined)
  assert.equal(d.hasRecentVoteMuteFor.get('g1', 't5', since), undefined, 'outside the window')
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('old ballots and old vote mutes are pruned and recent ones are kept', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  d.upsertVoteBallot.run({ guild_id: 'g1', message_id: 'old', user_id: 'a', vote: 'red', created_at_ms: 100 })
  d.upsertVoteBallot.run({ guild_id: 'g1', message_id: 'new', user_id: 'a', vote: 'red', created_at_ms: 10_000 })
  d.pruneVoteBallots.run(5000)
  assert.deepEqual([d.listVoteBallots.all('old').length, d.listVoteBallots.all('new').length], [0, 1])
  d.claimVoteMute.run(claim({ message_id: 'old', created_at_ms: 100 }))
  d.claimVoteMute.run(claim({ message_id: 'new', created_at_ms: 10_000 }))
  d.pruneVoteMutes.run(5000)
  assert.equal(d.getVoteMuteForMessage.get('g1', 'old'), undefined)
  assert.ok(d.getVoteMuteForMessage.get('g1', 'new'))
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
