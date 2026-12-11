import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDuration, formatDuration, extractInviteCodes, registerYoungJoin, pruneExpiredEntries, MOD_ACTION_DM, type JoinState } from '../src/util.js'

test('parseDuration: units', () => {
  assert.equal(parseDuration('30s'), 30_000)
  assert.equal(parseDuration('10m'), 600_000)
  assert.equal(parseDuration('2h'), 7_200_000)
  assert.equal(parseDuration('1w'), 604_800_000)
})

test('parseDuration: bare number means minutes', () => {
  assert.equal(parseDuration('15'), 900_000)
})

test('parseDuration: 28d is the max, 29d is rejected', () => {
  assert.equal(parseDuration('28d'), 2_419_200_000)
  assert.equal(parseDuration('29d'), null)
})

test('parseDuration: rejects zero, negative, and garbage', () => {
  assert.equal(parseDuration('0m'), null)
  assert.equal(parseDuration('-5m'), null)
  assert.equal(parseDuration('soon'), null)
})

test('formatDuration', () => {
  assert.equal(formatDuration(5_400_000), '1h 30m')
  assert.equal(formatDuration(86_400_000), '1d')
  assert.equal(formatDuration(0), '0s')
})

test('extractInviteCodes: plain and full-url forms', () => {
  assert.deepEqual(extractInviteCodes('join discord.gg/SHagGRQDT now'), ['SHagGRQDT'])
  assert.deepEqual(extractInviteCodes('https://discord.com/invite/abc-123'), ['abc-123'])
  assert.deepEqual(extractInviteCodes('discord.me/coolserver'), ['coolserver'])
})

test('extractInviteCodes: case preserved, duplicates collapsed, no false match', () => {
  assert.deepEqual(extractInviteCodes('discord.gg/AbCdEf'), ['AbCdEf'])
  assert.deepEqual(extractInviteCodes('discord.gg/aaa discord.gg/aaa discord.gg/bbb'), ['aaa', 'bbb'])
  assert.deepEqual(extractInviteCodes('check out https://example.com/discord'), [])
})

test('registerYoungJoin: no trigger below the burst threshold', () => {
  const W = 60_000
  const st: JoinState = { joins: [], activeUntil: 0 }
  assert.equal(registerYoungJoin(st, 'a', 1000, 3, W), null)
  assert.equal(registerYoungJoin(st, 'b', 2000, 3, W), null)
})

test('registerYoungJoin: hitting the burst triggers with all accumulated ids', () => {
  const W = 60_000
  const st: JoinState = { joins: [], activeUntil: 0 }
  registerYoungJoin(st, 'a', 1000, 3, W)
  registerYoungJoin(st, 'b', 2000, 3, W)
  const result = registerYoungJoin(st, 'c', 3000, 3, W)
  assert.deepEqual(result, { targets: ['a', 'b', 'c'], wasActive: false })
})

test('registerYoungJoin: while active, a single further join triggers alone', () => {
  const W = 60_000
  const st: JoinState = { joins: [], activeUntil: 0 }
  registerYoungJoin(st, 'a', 1000, 3, W)
  registerYoungJoin(st, 'b', 2000, 3, W)
  registerYoungJoin(st, 'c', 3000, 3, W)
  const result = registerYoungJoin(st, 'd', 10_000, 3, W)
  assert.deepEqual(result, { targets: ['d'], wasActive: true })
})

test('registerYoungJoin: stale joins outside the window are dropped, no trigger', () => {
  const W = 60_000
  const st: JoinState = { joins: [], activeUntil: 0 }
  registerYoungJoin(st, 'a', 0, 3, W)
  registerYoungJoin(st, 'b', 1000, 3, W)
  assert.equal(registerYoungJoin(st, 'c', W + 5000, 3, W), null)
})

test('pruneExpiredEntries: removes only entries past their expiry, returns the count removed', () => {
  const cache = new Map<string, { expires: number }>([
    ['a', { expires: 1000 }],
    ['b', { expires: 5000 }],
    ['c', { expires: 2000 }],
  ])
  const removed = pruneExpiredEntries(cache, 3000)
  assert.equal(removed, 2, 'a and c are expired at now=3000, b is not')
  assert.deepEqual([...cache.keys()], ['b'])
})

test('pruneExpiredEntries: an entry exactly at its expiry is removed (inclusive)', () => {
  const cache = new Map<string, { expires: number }>([['a', { expires: 1000 }]])
  pruneExpiredEntries(cache, 1000)
  assert.equal(cache.size, 0)
})

test('pruneExpiredEntries: nothing expired means nothing removed', () => {
  const cache = new Map<string, { expires: number }>([
    ['a', { expires: 5000 }],
    ['b', { expires: 6000 }],
  ])
  const removed = pruneExpiredEntries(cache, 1000)
  assert.equal(removed, 0)
  assert.equal(cache.size, 2)
})

test('pruneExpiredEntries: empty cache does not throw', () => {
  const cache = new Map<string, { expires: number }>()
  assert.equal(pruneExpiredEntries(cache, Date.now()), 0)
})

test('MOD_ACTION_DM: warn message names the guild and includes the reason', () => {
  const msg = MOD_ACTION_DM('Test Server', 'warned', 'spamming links')
  assert.ok(msg.includes('warning'))
  assert.ok(msg.includes('**Test Server**'))
  assert.ok(msg.includes('Reason: spamming links'))
})

test('MOD_ACTION_DM: kick and ban wording is unchanged', () => {
  assert.equal(
    MOD_ACTION_DM('Test Server', 'kicked', 'r'),
    'You have been kicked from **Test Server**.\n\nReason: r',
  )
  assert.equal(
    MOD_ACTION_DM('Test Server', 'banned', 'r'),
    'You have been banned from **Test Server**.\n\nReason: r',
  )
})