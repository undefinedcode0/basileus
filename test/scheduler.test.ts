import test from 'node:test'
import assert from 'node:assert/strict'
import { Scheduler, backoffMs, type ScheduledRow, type SchedulerStore } from '../src/scheduler.js'

function memoryStore(rows: ScheduledRow[]) {
  const failed = new Map<number, string>()
  const store: SchedulerStore = {
    listDue: (now, limit) => rows.filter((r) => !failed.has(r.id) && r.execute_at_ms <= now).sort((a, b) => a.execute_at_ms - b.execute_at_ms).slice(0, limit),
    complete: (id) => void rows.splice(rows.findIndex((r) => r.id === id), 1),
    retryAt: (id, at) => {
      const r = rows.find((x) => x.id === id)!
      r.attempts++
      r.execute_at_ms = at
    },
    fail: (id, err) => void failed.set(id, err),
  }
  return { store, rows, failed }
}

const row = (id: number, at: number, action = 'unban'): ScheduledRow => ({ id, guild_id: 'g', user_id: `u${id}`, action, execute_at_ms: at, payload: null, attempts: 0 })

test('runs overdue rows and leaves future ones', async () => {
  const { store, rows } = memoryStore([row(1, 100), row(2, 200), row(3, 9_000)])
  const seen: number[] = []
  const s = new Scheduler({ store, handlers: { unban: async (r) => void seen.push(r.id) }, now: () => 1_000 })
  await s.tick()
  assert.deepEqual(seen, [1, 2])
  assert.deepEqual(rows.map((r) => r.id), [3])
})

test('a throwing handler is retried with backoff, then failed and reported', async () => {
  const { store, rows, failed } = memoryStore([row(1, 0)])
  let clock = 1_000
  let calls = 0
  const reported: string[] = []
  const s = new Scheduler({
    store,
    handlers: { unban: async () => { calls++; throw new Error('boom') } },
    onFail: (_r, e) => void reported.push(e),
    now: () => clock,
    maxAttempts: 3,
    baseBackoffMs: 10,
    maxBackoffMs: 1_000,
  })
  await s.tick()
  assert.equal(calls, 1)
  assert.equal(rows[0].execute_at_ms, 1_000 + 10)
  await s.tick()
  assert.equal(calls, 1, 'not due yet')
  clock += 10
  await s.tick()
  clock += 20
  await s.tick()
  assert.equal(calls, 3)
  assert.equal(failed.get(1), 'boom')
  assert.deepEqual(reported, ['boom'])
  clock += 100_000
  await s.tick()
  assert.equal(calls, 3, 'failed rows stop running')
})

test('an unknown action is failed instead of looping', async () => {
  const { store, failed } = memoryStore([row(1, 0, 'mystery')])
  const s = new Scheduler({ store, handlers: {}, now: () => 5 })
  await s.tick()
  assert.match(failed.get(1)!, /no handler/)
})

test('a throwing onFail does not break the tick', async () => {
  const { store } = memoryStore([row(1, 0, 'mystery'), row(2, 0)])
  const seen: number[] = []
  const s = new Scheduler({ store, handlers: { unban: async (r) => void seen.push(r.id) }, onFail: () => { throw new Error('x') }, now: () => 5 })
  await s.tick()
  assert.deepEqual(seen, [2])
})

test('overlapping ticks do not double-run a row', async () => {
  const { store } = memoryStore([row(1, 0)])
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const s = new Scheduler({ store, handlers: { unban: async () => { calls++; await gate } }, now: () => 5 })
  const first = s.tick()
  const second = await s.tick()
  release()
  await first
  assert.equal(second, 0)
  assert.equal(calls, 1)
})

test('drains more rows than one batch', async () => {
  const { store, rows } = memoryStore(Array.from({ length: 7 }, (_, i) => row(i + 1, 0)))
  const s = new Scheduler({ store, handlers: { unban: async () => {} }, now: () => 5, batchSize: 3 })
  await s.tick()
  assert.equal(rows.length, 0)
})

test('backoff doubles and caps', () => {
  assert.equal(backoffMs(0, 60_000, 3_600_000), 60_000)
  assert.equal(backoffMs(3, 60_000, 3_600_000), 480_000)
  assert.equal(backoffMs(10, 60_000, 3_600_000), 3_600_000)
})
