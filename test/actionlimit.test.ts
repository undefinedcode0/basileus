import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ActionLimiter } from '../src/actionlimit.js'

const KEY = 'g1:mod1'

test('actions are allowed up to the limit and then refused with a retry time', () => {
  const l = new ActionLimiter(10 * 60_000)
  for (let i = 0; i < 3; i++) assert.deepEqual(l.tryAcquire(KEY, 3, 1000 + i), { ok: true })
  const blocked = l.tryAcquire(KEY, 3, 5000)
  assert.deepEqual(blocked, { ok: false, used: 3, retryAfterMs: 1000 + 10 * 60_000 - 5000 })
})

test('slots free up as the window moves on', () => {
  const l = new ActionLimiter(1000)
  l.tryAcquire(KEY, 2, 0)
  l.tryAcquire(KEY, 2, 400)
  assert.equal(l.tryAcquire(KEY, 2, 800).ok, false)
  assert.equal(l.tryAcquire(KEY, 2, 1001).ok, true, 'the action at 0 has aged out')
  assert.equal(l.tryAcquire(KEY, 2, 1002).ok, false)
})

test('a limit of zero means off and records nothing', () => {
  const l = new ActionLimiter(1000)
  for (let i = 0; i < 20; i++) assert.deepEqual(l.tryAcquire(KEY, 0, i), { ok: true })
  assert.equal(l.tryAcquire(KEY, 1, 100).ok, true, 'nothing was counted while it was off')
})

test('release gives back the most recent slot', () => {
  const l = new ActionLimiter(1000)
  l.tryAcquire(KEY, 1, 0)
  assert.equal(l.tryAcquire(KEY, 1, 1).ok, false)
  l.release(KEY)
  assert.equal(l.tryAcquire(KEY, 1, 2).ok, true)
  l.release('nobody')
})

test('moderators and servers are counted separately', () => {
  const l = new ActionLimiter(1000)
  assert.equal(l.tryAcquire('g1:mod1', 1, 0).ok, true)
  assert.equal(l.tryAcquire('g1:mod2', 1, 0).ok, true)
  assert.equal(l.tryAcquire('g2:mod1', 1, 0).ok, true)
  assert.equal(l.tryAcquire('g1:mod1', 1, 1).ok, false)
})

test('the alert fires once per window per moderator', () => {
  const l = new ActionLimiter(1000)
  assert.equal(l.shouldAlert(KEY, 0), true)
  assert.equal(l.shouldAlert(KEY, 500), false)
  assert.equal(l.shouldAlert('g1:mod2', 500), true)
  assert.equal(l.shouldAlert(KEY, 1000), true)
})
