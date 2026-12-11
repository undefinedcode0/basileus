import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDb } from '../src/db.js'
import { WORD_FILTER_WARN_DM } from '../src/util.js'
import { WORD_FILTER_ESCALATION, WORD_FILTER_WARN_PREFIX, shouldDm, shouldTimeout, wordFilterWarnReason } from '../src/wordfilter.js'

test('the warning DM says what it was asked to say, with the server name in it', () => {
  assert.equal(
    WORD_FILTER_WARN_DM('My Server'),
    'You have been warned in **My Server** for using a slur/banned word. Watch your language next time.',
  )
})

test('the warning DM adds the timeout length only when there was one', () => {
  assert.ok(WORD_FILTER_WARN_DM('S', 10 * 60_000).endsWith(' You have also been timed out for 10 minutes.'))
  assert.ok(WORD_FILTER_WARN_DM('S', 60_000).endsWith(' You have also been timed out for 1 minute.'))
  assert.equal(WORD_FILTER_WARN_DM('S', 0), WORD_FILTER_WARN_DM('S'))
})

test('the warn reason starts with the prefix the strike count looks for and names the filter', () => {
  const reason = wordFilterWarnReason({ id: 7, label: 'slurs 1' })
  assert.ok(reason.startsWith(WORD_FILTER_WARN_PREFIX))
  assert.ok(reason.includes('#7') && reason.includes('slurs 1'))
})

test('the default escalation times a user out on the third strike and every one after', () => {
  assert.equal(WORD_FILTER_ESCALATION.timeoutAfter, 3)
  assert.deepEqual([1, 2, 3, 4, 10].map((n) => shouldTimeout(n)), [false, false, true, true, true])
})

test('a timeout threshold of 0 leaves only the warning', () => {
  const off = { ...WORD_FILTER_ESCALATION, timeoutAfter: 0 }
  assert.equal(shouldTimeout(50, off), false)
})

test('a user who cannot be timed out stops getting DMs after the first few', () => {
  assert.deepEqual([1, 2, 3, 4, 20].map((n) => shouldDm(n, false)), [true, true, true, false, false])
  assert.equal(shouldDm(20, true), true)
})

test('countRecentWarnsByKind counts one user in one guild, inside the window, for the right kind, and skips removed warnings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-strikes-'))
  const d = initDb(path.join(dir, 'a.sqlite'))
  const now = 10_000_000
  const warn = (guild: string, user: string, kind: string, reason: string, at: number) =>
    d.insertWarn.run({ guild_id: guild, user_id: user, moderator_id: 'bot', reason, kind, created_at_ms: at })
  const auto = wordFilterWarnReason({ id: 1, label: 'x' })

  warn('g1', 'u1', 'wordfilter', auto, now - 1000)
  warn('g1', 'u1', 'wordfilter', auto, now - 5000)
  warn('g1', 'u1', 'wordfilter', auto, now - 900_000)
  warn('g1', 'u1', 'manual', 'Spamming in #general', now - 1000)
  warn('g1', 'u1', 'manual', auto, now - 1000)
  warn('g1', 'u2', 'wordfilter', auto, now - 1000)
  warn('g2', 'u1', 'wordfilter', auto, now - 1000)

  const count = (guild: string, user: string, since: number) =>
    (d.countRecentWarnsByKind.get(guild, user, since, 'wordfilter') as { count: number }).count
  assert.equal(count('g1', 'u1', now - 60_000), 2, 'a mod typing the same text by hand is not an automatic strike')
  assert.equal(count('g1', 'u1', now - 1_000_000), 3)
  assert.equal(count('g1', 'u2', now - 60_000), 1)
  assert.equal(count('g3', 'u1', 0), 0)

  const id = (d.listWarns.all('g1', 'u2', 10) as Array<{ id: number }>)[0].id
  d.deleteWarn.get('mod', now, id, 'g1')
  assert.equal(count('g1', 'u2', now - 60_000), 0, 'a removed warning stops counting')
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
