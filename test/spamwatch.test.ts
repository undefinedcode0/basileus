import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SpamWatch, isSpamCandidate, normalizeForSpam, type SpamAttachment } from '../src/spamwatch.js'

const LINK = 'free nitro for everyone https://discord-gift.example/claim'

function post(w: SpamWatch, channelId: string, at: number, content = LINK, extra: { attachments?: SpamAttachment[] } = {}) {
  return w.record({ guildId: 'g1', userId: 'u1', channelId, messageId: `m-${channelId}-${at}`, content, now: at, ...extra })
}

test('the same message in three channels inside the window is a hit, with every copy returned', () => {
  const w = new SpamWatch()
  assert.equal(post(w, 'c1', 1000), null)
  assert.equal(post(w, 'c2', 2000), null)
  const hit = post(w, 'c3', 3000)
  assert.ok(hit)
  assert.deepEqual(hit.channelIds, ['c1', 'c2', 'c3'])
  assert.deepEqual(hit.entries.map((e) => e.messageId), ['m-c1-1000', 'm-c2-2000', 'm-c3-3000'])
})

test('two channels is not enough, and neither is posting the same thing repeatedly in one channel', () => {
  const w = new SpamWatch()
  assert.equal(post(w, 'c1', 1000), null)
  assert.equal(post(w, 'c2', 2000), null)
  const solo = new SpamWatch()
  for (let i = 0; i < 6; i++) assert.equal(post(solo, 'c1', 1000 + i), null)
})

test('copies older than the window no longer count', () => {
  const w = new SpamWatch(60_000, 3)
  post(w, 'c1', 0)
  post(w, 'c2', 30_000)
  assert.equal(post(w, 'c3', 70_000), null, 'the first copy has expired')
  assert.ok(post(w, 'c4', 80_000), 'but c2, c3 and c4 are inside one window')
})

test('different users and different servers are tracked separately', () => {
  const w = new SpamWatch()
  w.record({ guildId: 'g1', userId: 'u1', channelId: 'c1', messageId: 'a', content: LINK, now: 1 })
  w.record({ guildId: 'g1', userId: 'u2', channelId: 'c2', messageId: 'b', content: LINK, now: 2 })
  w.record({ guildId: 'g2', userId: 'u1', channelId: 'c3', messageId: 'c', content: LINK, now: 3 })
  assert.equal(w.trackedUsers, 3)
  assert.equal(w.record({ guildId: 'g1', userId: 'u1', channelId: 'c4', messageId: 'd', content: LINK, now: 4 }), null)
})

test('case, spacing and zero-width characters do not hide a repeat', () => {
  const w = new SpamWatch()
  post(w, 'c1', 1, 'FREE NITRO for everyone   https://discord-gift.example/claim')
  post(w, 'c2', 2, 'free nitro for\teveryone https://discord-gift.example/claim')
  const hit = post(w, 'c3', 3, 'free\u200b nitro for everyone https://discord-gift.example/claim')
  assert.ok(hit)
  assert.equal(normalizeForSpam('  A\u200bB \n C '), 'ab c')
})

test('ordinary short chatter is never tracked, even when repeated everywhere', () => {
  const w = new SpamWatch()
  for (const [i, c] of ['c1', 'c2', 'c3', 'c4'].entries()) assert.equal(post(w, c, i, 'good morning everyone'), null)
  assert.equal(w.trackedUsers, 0)
  assert.equal(isSpamCandidate('good morning everyone', []), false)
  assert.equal(isSpamCandidate('check t.me/scam', []), true)
  assert.equal(isSpamCandidate('x'.repeat(40), []), true)
})

test('the same file in three channels is a hit, different files with the same name are not', () => {
  const w = new SpamWatch()
  const file = (size: number) => ({ attachments: [{ name: 'image.png', size }] })
  assert.equal(post(w, 'c1', 1, '', file(5000)), null)
  assert.equal(post(w, 'c2', 2, '', file(5000)), null)
  assert.ok(post(w, 'c3', 3, '', file(5000)))

  const other = new SpamWatch()
  post(other, 'c1', 1, '', file(100))
  post(other, 'c2', 2, '', file(200))
  assert.equal(post(other, 'c3', 3, '', file(300)), null)
})

test('after a hit the copies are forgotten, so one more message does not fire again', () => {
  const w = new SpamWatch()
  post(w, 'c1', 1)
  post(w, 'c2', 2)
  assert.ok(post(w, 'c3', 3))
  assert.equal(post(w, 'c4', 4), null)
})

test('a different message in between does not reset the count for the repeated one', () => {
  const w = new SpamWatch()
  post(w, 'c1', 1)
  post(w, 'c2', 2, 'a completely different link https://example.com/other')
  post(w, 'c2', 3)
  assert.ok(post(w, 'c3', 4))
})

test('sweep drops users whose copies have all expired', () => {
  const w = new SpamWatch(60_000, 3)
  post(w, 'c1', 0)
  assert.equal(w.trackedUsers, 1)
  w.sweep(120_000)
  assert.equal(w.trackedUsers, 0)
})
