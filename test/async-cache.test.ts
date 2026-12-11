import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsyncCache } from '../src/util.js'

const tick = () => new Promise((r) => setImmediate(r))

test('concurrent callers for one key share a single computation', async () => {
  const cache = new AsyncCache<number>(10, 1000)
  let calls = 0
  const slow = async () => {
    calls++
    await tick()
    return 42
  }
  const results = await Promise.all([cache.get('a', slow), cache.get('a', slow), cache.get('a', slow)])
  assert.deepEqual(results, [42, 42, 42])
  assert.equal(calls, 1)
})

test('a settled value is served from cache on later calls', async () => {
  const cache = new AsyncCache<string>(10, 1000)
  let calls = 0
  const fn = async () => (++calls, 'x')
  await cache.get('k', fn)
  assert.equal(await cache.get('k', fn), 'x')
  assert.equal(calls, 1)
})

test('falsy values are cached like any other', async () => {
  const cache = new AsyncCache<string | number>(10, 1000)
  let calls = 0
  await cache.get('empty', async () => (++calls, ''))
  await cache.get('zero', async () => (++calls, 0))
  assert.equal(await cache.get('empty', async () => (++calls, 'nope')), '')
  assert.equal(await cache.get('zero', async () => (++calls, 99)), 0)
  assert.equal(calls, 2)
})

test('failures are not cached and every waiting caller sees the rejection', async () => {
  const cache = new AsyncCache<number>(10, 1000)
  let calls = 0
  const failing = async () => {
    calls++
    await tick()
    throw new Error('boom')
  }
  const settled = await Promise.allSettled([cache.get('k', failing), cache.get('k', failing)])
  assert.deepEqual(settled.map((s) => s.status), ['rejected', 'rejected'])
  assert.equal(calls, 1)
  assert.equal(await cache.get('k', async () => (++calls, 7)), 7)
  assert.equal(calls, 2)
})

test('entries expire after the ttl', async () => {
  let now = 1000
  const cache = new AsyncCache<number>(10, 500, () => now)
  let calls = 0
  const fn = async () => ++calls
  assert.equal(await cache.get('k', fn), 1)
  now += 400
  assert.equal(await cache.get('k', fn), 1)
  now += 200
  assert.equal(await cache.get('k', fn), 2)
})

test('the oldest entry is evicted once the cache is full', async () => {
  const cache = new AsyncCache<number>(2, 1000)
  let calls = 0
  const fn = async () => ++calls
  await cache.get('a', fn)
  await cache.get('b', fn)
  await cache.get('c', fn)
  assert.equal(cache.size, 2)
  assert.equal(await cache.get('a', fn), 4)
})

test('reading an entry protects it from eviction', async () => {
  const cache = new AsyncCache<string>(2, 1000)
  const make = (v: string) => async () => v
  await cache.get('a', make('a1'))
  await cache.get('b', make('b1'))
  await cache.get('a', make('a2'))
  await cache.get('c', make('c1'))
  assert.equal(await cache.get('a', make('a3')), 'a1')
  assert.equal(await cache.get('b', make('b2')), 'b2')
})