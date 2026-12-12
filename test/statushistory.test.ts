import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import nodeCrypto from 'node:crypto'

const historyUrl = new URL('../site/functions/_history.js', import.meta.url)
const statusUrl = new URL('../site/functions/api/status.js', import.meta.url)
const needsSite = { skip: fs.existsSync(historyUrl) ? false : 'site/ is a separate repo and is not checked out here' }

type Entry = [number, number, number | null, number]
type Lib = {
  BUCKET_MS: number
  BUCKETS: number
  cleanHistory(raw: unknown, now: number): Entry[]
  addSample(history: unknown, sample: { status: string; ping: number | null }, now: number): Entry[]
}
const lib = async () => (await import(historyUrl.href)) as Lib

const T0 = 1_800_000_000_000 - (1_800_000_000_000 % 300_000)

test('the first sample opens a bucket and later samples in it merge, worst status wins', needsSite, async () => {
  const { addSample, BUCKET_MS } = await lib()
  let h = addSample(undefined, { status: 'up', ping: 40 }, T0 + 10_000)
  assert.deepEqual(h, [[T0 / BUCKET_MS, 0, 40, 1]])
  h = addSample(h, { status: 'down', ping: null }, T0 + 130_000)
  h = addSample(h, { status: 'up', ping: 60 }, T0 + 250_000)
  assert.equal(h.length, 1)
  assert.equal(h[0][1], 3)
  assert.equal(h[0][2], 50)
  assert.equal(h[0][3], 2)
})

test('a sample in a later bucket appends and keeps a gap when nothing was reported', needsSite, async () => {
  const { addSample, BUCKET_MS } = await lib()
  let h = addSample([], { status: 'up', ping: 10 }, T0)
  h = addSample(h, { status: 'pending', ping: null }, T0 + 3 * BUCKET_MS)
  assert.deepEqual(
    h.map((e) => e[0] - T0 / BUCKET_MS),
    [0, 3],
  )
  assert.equal(h[1][1], 2)
  assert.equal(h[1][2], null)
})

test('entries older than 24 hours are dropped', needsSite, async () => {
  const { addSample, BUCKET_MS, BUCKETS } = await lib()
  const first = T0 / BUCKET_MS
  let h = addSample([], { status: 'up', ping: 10 }, T0)
  h = addSample(h, { status: 'up', ping: 10 }, T0 + (BUCKETS - 1) * BUCKET_MS)
  assert.deepEqual(
    h.map((e) => e[0]),
    [first, first + BUCKETS - 1],
  )
  h = addSample(h, { status: 'up', ping: 10 }, T0 + BUCKETS * BUCKET_MS)
  assert.deepEqual(
    h.map((e) => e[0]),
    [first + BUCKETS - 1, first + BUCKETS],
  )
})

test('malformed stored history is discarded entry by entry', needsSite, async () => {
  const { cleanHistory } = await lib()
  const b = T0 / 300_000
  assert.deepEqual(cleanHistory('nope', T0), [])
  assert.deepEqual(cleanHistory(null, T0), [])
  const dirty = [
    [b - 5, 1, 20, 1],
    [b - 4, 9, 20, 1],
    [b - 3, 0, -5, 1],
    [b - 3, 0, 'x', 1],
    [b - 2, 0, 20],
    [b - 2.5, 0, 20, 1],
    [b - 2, 0, null, 0],
    [b - 2, 0, null, 0],
    [b - 100000, 0, null, 0],
    [b + 50, 0, null, 0],
    'junk',
    [b, 3, null, 0],
  ]
  assert.deepEqual(cleanHistory(dirty, T0), [
    [b - 5, 1, 20, 1],
    [b - 2, 0, null, 0],
    [b, 3, null, 0],
  ])
})

test('three days of pushes every two minutes never exceed one day of buckets', needsSite, async () => {
  const { addSample, BUCKETS } = await lib()
  let h: Entry[] = []
  for (let i = 0; i < 3 * 720; i++) h = addSample(h, { status: i % 97 === 0 ? 'down' : 'up', ping: 30 + (i % 7) }, T0 + i * 120_000)
  assert.equal(h.length, BUCKETS)
  for (let i = 1; i < h.length; i++) assert.ok(h[i][0] > h[i - 1][0])
})

test('the status function stores history itself and ignores history sent by the pusher', needsSite, async () => {
  const subtle = globalThis.crypto.subtle as unknown as { timingSafeEqual?: (a: ArrayBuffer, b: ArrayBuffer) => boolean }
  if (!subtle.timingSafeEqual) {
    Object.defineProperty(subtle, 'timingSafeEqual', {
      value: (a: ArrayBuffer, b: ArrayBuffer) => nodeCrypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)),
    })
  }
  const status = (await import(statusUrl.href)) as {
    onRequestGet(ctx: unknown): Promise<Response>
    onRequestPut(ctx: unknown): Promise<Response>
  }

  const store = new Map<string, string>()
  const env = {
    STATUS_TOKEN: 'secret',
    STATUS: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) },
  }
  const put = (body: unknown, token = 'secret') =>
    status.onRequestPut({
      env,
      request: new Request('https://example.test/api/status', {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    })

  const clock = mock.method(Date, 'now', () => T0 + 5_000)
  try {
    assert.equal((await put({ monitors: [] }, 'wrong')).status, 401)
    assert.equal(store.size, 0)

    const sneaky = [[T0 / 300_000 - 3, 3, null, 0]]
    assert.equal((await put({ monitors: [{ name: 'basileus', status: 'up', uptime24: 99, ping: 40, history: sneaky }] })).status, 204)
    clock.mock.mockImplementation(() => T0 + 125_000)
    assert.equal((await put({ monitors: [{ name: 'basileus', status: 'down', uptime24: 99, ping: null }] })).status, 204)
    clock.mock.mockImplementation(() => T0 + 605_000)
    assert.equal((await put({ monitors: [{ name: 'basileus', status: 'up', uptime24: 99, ping: 50 }] })).status, 204)

    const res = await status.onRequestGet({ env })
    const data = (await res.json()) as { stale: boolean; monitors: Array<{ name: string; history: Entry[] }> }
    assert.equal(data.stale, false)
    assert.deepEqual(data.monitors[0].history, [
      [T0 / 300_000, 3, 40, 1],
      [T0 / 300_000 + 2, 0, 50, 1],
    ])
  } finally {
    clock.mock.restore()
  }
})
