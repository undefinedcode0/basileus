import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeDateRange, mapDynoAction, parseDynoLog, parseDynoTime, parseTimeZone, planDynoImport, type DynoRow } from '../src/dynoimport.js'
import { UNKNOWN_DATE_MS } from '../src/modsync.js'

const U1 = '100000000000000001'
const U2 = '100000000000000002'
const U3 = '100000000000000003'

const local = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo, d, h, mi, s).getTime()

test('dyno dates are read in the formats the dashboard shows, in the machine local time', () => {
  assert.equal(parseDynoTime('Fri, Nov 20, 2026 1:54 PM'), local(2026, 10, 20, 13, 54))
  assert.equal(parseDynoTime('Thu, Oct 8, 2026 9:29:07 AM'), local(2026, 9, 8, 9, 29, 7))
  assert.equal(parseDynoTime('Sun, Sep 27, 2026 12:05 AM'), local(2026, 8, 27, 0, 5))
  assert.equal(parseDynoTime('Sun, Sep 27, 2026 12:05 PM'), local(2026, 8, 27, 12, 5))
  assert.equal(parseDynoTime('Mon, Sep 14, 2026 15:30'), local(2026, 8, 14, 15, 30))
  assert.equal(parseDynoTime('Sat, Oct 10, 2026'), local(2026, 9, 10))
  assert.equal(parseDynoTime('Fri, Nov 20, 2026 1:54…'), local(2026, 10, 20, 1, 54))
  assert.equal(parseDynoTime('2026-11-20T13:54:00Z'), Date.UTC(2026, 10, 20, 13, 54))
})

test('a date that cannot be read becomes the bot\'s unknown date instead of a wrong one', () => {
  assert.equal(parseDynoTime(''), UNKNOWN_DATE_MS)
  assert.equal(parseDynoTime('yesterday'), UNKNOWN_DATE_MS)
  assert.equal(parseDynoTime('Feb 31, 2026 1:00 PM'), UNKNOWN_DATE_MS)
})

const MOD_HEADER = ['Time', 'Case #', 'Action', 'User ID', 'Username', 'Moderator', 'Reason'].join('\t')
const row = (...cells: string[]) => cells.join('\t')

test('a moderator log copied from the dashboard is read with its header', () => {
  const text = [
    MOD_HEADER,
    row('Fri, Nov 20, 2026 1:54 PM', '29', 'Ban', U1, 'spammer', 'modone', 'Scam links'),
    row('Thu, Oct 8, 2026 9:29 AM', '27', 'Kick', U2, 'rude', 'modtwo', ''),
  ].join('\n')
  const parsed = parseDynoLog(text)
  assert.ok(!('error' in parsed))
  assert.equal(parsed.layout, 'moderator log')
  assert.equal(parsed.invalid, 0)
  assert.deepEqual(parsed.rows, [
    { caseNumber: 29, action: 'ban', userId: U1, username: 'spammer', moderator: 'modone', moderatorId: null, reason: 'Scam links', createdAtMs: local(2026, 10, 20, 13, 54) },
    { caseNumber: 27, action: 'kick', userId: U2, username: 'rude', moderator: 'modtwo', moderatorId: null, reason: '', createdAtMs: local(2026, 9, 8, 9, 29) },
  ])
})

test('without a header, seven columns are taken in the dashboard order and five as a warning log', () => {
  const mod = parseDynoLog(row('Sat, Oct 10, 2026 9:20 PM', '28', 'Ban', U1, 'a', 'm', 'why'))
  assert.ok(!('error' in mod) && mod.layout === 'moderator log' && mod.rows[0].caseNumber === 28)

  const warn = parseDynoLog(row('Sat, Oct 10, 2026 9:20 PM', U1, 'a', 'm', 'be nice'))
  assert.ok(!('error' in warn))
  assert.equal(warn.layout, 'warning log')
  assert.deepEqual([warn.rows[0].action, warn.rows[0].caseNumber, warn.rows[0].reason], ['warn', null, 'be nice'])
})

test('a csv export works too, with quoted reasons and commas in an unquoted last column', () => {
  const csv = [
    'Time,Case #,Action,User ID,Username,Moderator,Reason',
    `"Fri, Nov 20, 2026 1:54 PM",29,Ban,${U1},spammer,modone,"said ""hi"", then spammed"`,
    `"Thu, Oct 8, 2026 9:29 AM",27,Ban,${U2},x,y,one, two, three`,
  ].join('\n')
  const parsed = parseDynoLog(csv)
  assert.ok(!('error' in parsed))
  assert.equal(parsed.rows[0].reason, 'said "hi", then spammed')
  assert.equal(parsed.rows[0].createdAtMs, local(2026, 10, 20, 13, 54))
  assert.equal(parsed.rows[1].reason, 'one, two, three')
})

test('header columns can come in any order', () => {
  const text = ['Reason\tUser ID\tAction\tCase #\tTime\tModerator\tUsername', row('r', U1, 'Ban', '5', 'Oct 8, 2026 1:00 PM', 'm', 'u')].join('\n')
  const parsed = parseDynoLog(text)
  assert.ok(!('error' in parsed))
  assert.deepEqual([parsed.rows[0].reason, parsed.rows[0].userId, parsed.rows[0].caseNumber, parsed.rows[0].moderator], ['r', U1, 5, 'm'])
})

test('rows with no usable user id are counted, not guessed at', () => {
  const parsed = parseDynoLog([row('t', '1', 'Ban', 'not-an-id', 'u', 'm', 'r'), row('t', '2', 'Ban', U1, 'u', 'm', 'r')].join('\n'))
  assert.ok(!('error' in parsed))
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.invalid, 1)
})

test('an empty file, an unrecognisable one and an oversized one give a clear error', () => {
  assert.deepEqual(parseDynoLog('  \n\n'), { error: 'The file is empty.' })
  const odd = parseDynoLog('just some text')
  assert.ok('error' in odd && odd.error.includes('Expected the Dyno moderator log'))
  const big = parseDynoLog(Array.from({ length: 5001 }, () => row('t', '1', 'Ban', U1, 'u', 'm', 'r')).join('\n'))
  assert.ok('error' in big && big.error.includes('5000'))
})

test('actions map to ban, kick or warn and everything else is skipped by name', () => {
  assert.deepEqual(mapDynoAction('Ban'), { kind: 'case', action: 'ban', tag: null })
  assert.deepEqual(mapDynoAction('tempban'), { kind: 'case', action: 'ban', tag: 'tempban' })
  assert.deepEqual(mapDynoAction('kick'), { kind: 'case', action: 'kick', tag: null })
  assert.deepEqual(mapDynoAction('softban'), { kind: 'case', action: 'kick', tag: 'softban' })
  assert.deepEqual(mapDynoAction('Warn'), { kind: 'warn' })
  assert.deepEqual(mapDynoAction('mute'), { kind: 'skip', label: 'mute' })
  assert.deepEqual(mapDynoAction(''), { kind: 'skip', label: 'unknown' })
})

const dyno = (over: Partial<DynoRow>): DynoRow => ({
  caseNumber: 1,
  action: 'ban',
  userId: U1,
  username: 'u',
  moderator: 'mod',
  moderatorId: null,
  reason: 'r',
  createdAtMs: 1000,
  ...over,
})

const plan = (rows: DynoRow[], extra: Partial<Parameters<typeof planDynoImport>[0]> = {}) =>
  planDynoImport({ guildId: 'g1', rows, invalid: 0, existingCases: [], existingWarns: [], now: 5_000_000, ...extra })

test('cases are created oldest first by dyno case number and keep the dyno number in the reason', () => {
  const result = plan([dyno({ caseNumber: 29, userId: U1, reason: 'late' }), dyno({ caseNumber: 11, userId: U2, reason: 'early' })])
  assert.deepEqual(result.cases.map((c) => [c.target_id, c.reason]), [
    [U2, '[Dyno #11] early'],
    [U1, '[Dyno #29] late'],
  ])
  const c = result.cases[0]
  assert.deepEqual(
    [c.action_type, c.source, c.audit_entry_id, c.moderator_id, c.moderator_tag, c.target_tag, c.created_at_ms],
    ['ban', 'import', 'dyno:11', '0', 'mod', 'u', 1000],
  )
})

test('a ban reason, tempban and softban are tagged, and a missing reason says so', () => {
  const result = plan([
    dyno({ caseNumber: 1, reason: '' }),
    dyno({ caseNumber: 2, action: 'tempban', userId: U2 }),
    dyno({ caseNumber: 3, action: 'softban', userId: U3 }),
  ])
  assert.deepEqual(result.cases.map((c) => [c.action_type, c.reason]), [
    ['ban', '[Dyno #1] No reason provided.'],
    ['ban', '[Dyno #2, tempban] r'],
    ['kick', '[Dyno #3, softban] r'],
  ])
})

test('running the same import twice adds nothing the second time', () => {
  const rows = [dyno({ caseNumber: 1 }), dyno({ caseNumber: 2, action: 'kick', userId: U2 }), dyno({ caseNumber: 3, action: 'warn', userId: U3 })]
  const first = plan(rows)
  assert.equal(first.cases.length, 2)
  assert.equal(first.warns.length, 1)

  const second = plan(rows, {
    existingCases: first.cases.map((c) => ({ target_id: c.target_id, action_type: c.action_type, audit_entry_id: c.audit_entry_id })),
    existingWarns: first.warns.map((w) => ({ user_id: w.user_id, reason: w.reason, created_at_ms: w.created_at_ms })),
  })
  assert.deepEqual([second.cases.length, second.warns.length, second.skippedExisting], [0, 0, 3])
})

test('a ban the bot already has is not duplicated, but a user banned twice in dyno keeps both', () => {
  const existing = [{ target_id: U1, action_type: 'ban' as const, audit_entry_id: null }]
  const result = plan([dyno({ caseNumber: 1, userId: U1 }), dyno({ caseNumber: 2, userId: U2 }), dyno({ caseNumber: 3, userId: U2 })], { existingCases: existing })
  assert.deepEqual(result.cases.map((c) => c.audit_entry_id), ['dyno:2', 'dyno:3'])
  assert.equal(result.skippedExisting, 1)
})

test('dyno warnings become warns with the dyno tag, the moderator name and the original date', () => {
  const result = plan([dyno({ caseNumber: null, action: 'warn', reason: 'be nice', moderator: 'modone', createdAtMs: 777 })])
  assert.deepEqual(result.warns, [{ user_id: U1, moderator_id: '0', reason: '[Dyno] be nice (by modone)', created_at_ms: 777 }])
  assert.equal(result.cases.length, 0)

  const unknownDate = plan([dyno({ action: 'warn', createdAtMs: 0 })])
  assert.equal(unknownDate.warns[0].created_at_ms, 5_000_000)
})

test('actions with no equivalent are left out and counted by name', () => {
  const result = plan([dyno({ action: 'mute' }), dyno({ action: 'Mute', caseNumber: 2 }), dyno({ action: 'unban', caseNumber: 3 }), dyno({ action: '', caseNumber: 4 })])
  assert.deepEqual(result.skippedActions, { mute: 2, unban: 1, unknown: 1 })
  assert.equal(result.cases.length, 0)
})

const UTC = parseTimeZone('UTC')!
const M1 = '900000000000000001'

const entry = (over: Record<string, unknown> = {}) => ({
  id: 'abc',
  guildId: 'g',
  caseNum: 29,
  userId: U1,
  user: { id: U1, username: 'spammer', discriminator: '0', avatarURL: '' },
  modId: M1,
  mod: { id: M1, username: 'modone', discriminator: '0', avatarURL: '' },
  type: 'Ban',
  reason: 'Scam links',
  message: '',
  limit: 0,
  isTimeout: false,
  createdAt: 'Fri, Nov 20, 2026 1:54 PM',
  ...over,
})
const json = (logs: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ logs, pageCount: 1, nextCursor: '', ...extra })

test('the json the dashboard loads is read, keeping the moderator account and the real username', () => {
  const parsed = parseDynoLog(
    json([entry(), entry({ caseNum: 28, userId: U2, user: { id: U2, username: 'deleted_user_abc' }, type: 'Kick', reason: 'No reason given.' })]),
    UTC,
  )
  assert.ok(!('error' in parsed))
  assert.deepEqual(parsed.rows, [
    { caseNumber: 29, action: 'ban', userId: U1, username: 'spammer', moderator: 'modone', moderatorId: M1, reason: 'Scam links', createdAtMs: Date.UTC(2026, 10, 20, 13, 54) },
    { caseNumber: 28, action: 'kick', userId: U2, username: 'deleted_user_abc', moderator: 'modone', moderatorId: M1, reason: '', createdAtMs: Date.UTC(2026, 10, 20, 13, 54) },
  ])
  assert.deepEqual([parsed.layout, parsed.invalid, parsed.hasMorePages], ['moderator log', 0, false])
})

test('json also works as a bare list, with ids taken from the nested user and moderator when the flat ones are missing', () => {
  const parsed = parseDynoLog('\uFEFF  ' + JSON.stringify([entry({ userId: undefined, modId: undefined })]), UTC)
  assert.ok(!('error' in parsed))
  assert.deepEqual([parsed.rows[0].userId, parsed.rows[0].moderatorId], [U1, M1])
  assert.equal(parsed.hasMorePages, false)
})

test('json entries without a usable user id are counted, a moderator without one is just unknown', () => {
  const parsed = parseDynoLog(json([entry({ userId: 'nope', user: {} }), 'junk', null, entry({ modId: 'x', mod: { username: 'someone' } })]), UTC)
  assert.ok(!('error' in parsed))
  assert.equal(parsed.rows.length, 1)
  assert.equal(parsed.invalid, 3)
  assert.deepEqual([parsed.rows[0].moderator, parsed.rows[0].moderatorId], ['someone', null])
})

test('a response with a next page says so, and a log of only warnings is read as a warning log', () => {
  const more = parseDynoLog(json([entry()], { nextCursor: 'abc123' }), UTC)
  assert.ok(!('error' in more) && more.hasMorePages)
  const warns = parseDynoLog(json([entry({ type: 'Warn' }), entry({ type: 'warn', caseNum: 30 })]), UTC)
  assert.ok(!('error' in warns) && warns.layout === 'warning log')
})

test('json that cannot be read, or has no logs list, gives a clear error', () => {
  const broken = parseDynoLog('{"logs": [')
  assert.ok('error' in broken && broken.error.includes('JSON'))
  const empty = parseDynoLog('{"nothing": true}')
  assert.ok('error' in empty && empty.error.includes('"logs"'))
})

test('time zones are accepted as utc, an offset or a name, and anything else is refused', () => {
  assert.deepEqual(parseTimeZone('UTC'), { kind: 'offset', minutes: 0 })
  assert.deepEqual(parseTimeZone('-06:00'), { kind: 'offset', minutes: -360 })
  assert.deepEqual(parseTimeZone('UTC+5:30'), { kind: 'offset', minutes: 330 })
  assert.deepEqual(parseTimeZone('+0530'), { kind: 'offset', minutes: 330 })
  assert.deepEqual(parseTimeZone('America/Chicago'), { kind: 'iana', name: 'America/Chicago' })
  for (const bad of ['', 'Mars/Base', '+15:00', '+05:75', 'nonsense']) assert.equal(parseTimeZone(bad), null, JSON.stringify(bad))
})

test('a date is turned into the right instant for utc, an offset and a named zone with daylight saving', () => {
  const text = 'Fri, Nov 20, 2026 1:54 PM'
  const chicago = parseTimeZone('America/Chicago')!
  assert.equal(parseDynoTime(text, UTC), Date.UTC(2026, 10, 20, 13, 54))
  assert.equal(parseDynoTime(text, parseTimeZone('-06:00')!), Date.UTC(2026, 10, 20, 19, 54))
  assert.equal(parseDynoTime(text, chicago), Date.UTC(2026, 10, 20, 19, 54), 'standard time in November')
  assert.equal(parseDynoTime('Thu, Oct 8, 2026 9:29 AM', chicago), Date.UTC(2026, 9, 8, 14, 29), 'daylight time in October')
  assert.equal(parseDynoTime('Sun, Mar 8, 2026 3:30 AM', chicago), Date.UTC(2026, 2, 8, 8, 30), 'just after the clocks go forward')
})

test('the moderator account is kept on cases and warnings when the log has it, and falls back to the name or nothing', () => {
  const result = plan([
    dyno({ caseNumber: 1, moderatorId: M1, moderator: 'modone' }),
    dyno({ caseNumber: 2, userId: U2, moderatorId: null, moderator: '' }),
    dyno({ caseNumber: 3, userId: U3, moderatorId: M1, moderator: '' }),
    dyno({ caseNumber: 4, action: 'warn', userId: U3, moderatorId: M1 }),
  ])
  assert.deepEqual(result.cases.map((c) => [c.moderator_id, c.moderator_tag]), [[M1, 'modone'], ['0', 'Unknown'], [M1, M1]])
  assert.equal(result.warns[0].moderator_id, M1)
})

test('the date range names the oldest and newest case with timestamps the reader sees in their own time zone', () => {
  const cases = plan([
    dyno({ caseNumber: 2, createdAtMs: 2_000_000 }),
    dyno({ caseNumber: 1, userId: U2, createdAtMs: 1_000_000 }),
    dyno({ caseNumber: 3, userId: U3, createdAtMs: 0 }),
  ]).cases
  assert.equal(describeDateRange(cases), 'Oldest: #1, <t:1000:f>\nNewest: #2, <t:2000:f>')
  assert.equal(describeDateRange([]), null)
})

test('rows without a case number are still imported as cases, just without an id to dedupe on', () => {
  const result = plan([dyno({ caseNumber: null })])
  assert.equal(result.cases.length, 1)
  assert.equal(result.cases[0].audit_entry_id, null)
  assert.equal(result.cases[0].reason, '[Dyno] r')
})
