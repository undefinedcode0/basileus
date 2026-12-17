import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createDashboardServer, type Change, type DashboardColumns, type DashboardDeps } from '../src/dashboardapi.js'

const secret = 's'.repeat(32)
const admin = '111111111111111111'
const stranger = '222222222222222222'
const guildId = '333333333333333333'

async function setup(overrides: Partial<DashboardDeps> = {}) {
  const settings: DashboardColumns = {
    antiscam_enabled: 1,
    antiscam_action: 'ban',
    word_filter_enabled: 0,
    invite_filter_enabled: 0,
    ad_filter_enabled: 0,
    spam_filter_enabled: 0,
    link_filter_enabled: 0,
  }
  const logs: Change[][] = []
  const moves: unknown[] = []
  const server = createDashboardServer({
    secret,
    getLogs: async () => ({ channels: [], logs: { default: null, moderation: null, messages: null, automod: null, joins: null, members: null } }),
    setLog: async (_g, _u, _n, key, channelId) => {
      if (channelId === '999999999999999999') return 'nope'
      moves.push([key, channelId])
      return null
    },
    manager: async (g, u) => (g === guildId && u === admin ? { guild: { id: g, name: 'test', icon: null }, username: 'admin' } : null),
    getSettings: () => ({ ...settings }),
    updateSettings: (_, fields) => void Object.assign(settings, fields),
    logChange: async (_g, _u, _n, changes) => void logs.push(changes),
    ...overrides,
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const call = async (path: string, { user = admin, auth = `Bearer ${secret}`, patch, raw }: { user?: string; auth?: string; patch?: unknown; raw?: string } = {}) => {
    const body = raw ?? (patch === undefined ? undefined : JSON.stringify(patch))
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'PATCH',
      headers: { authorization: auth, 'x-user-id': user, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body,
    })
    return { status: res.status, body: (await res.json()) as any }
  }

  return { call, settings, logs, moves, close: () => void server.close() }
}

const path = `/guilds/${guildId}/settings`

test('a short secret is refused', () => {
  assert.throws(() => createDashboardServer({ secret: 'short' } as DashboardDeps))
})

test('requests without the secret or a valid user id are refused', async (t) => {
  const s = await setup()
  t.after(s.close)
  assert.equal((await s.call(path, { auth: '' })).status, 401)
  assert.equal((await s.call(path, { auth: 'Bearer wrong' })).status, 401)
  assert.equal((await s.call(path, { user: 'me' })).status, 400)
})

test('only servers the user manages are listed', async (t) => {
  const s = await setup()
  t.after(s.close)
  const res = await s.call(`/guilds?ids=${guildId},444444444444444444,junk`)
  assert.deepEqual(res.body.guilds, [{ id: guildId, name: 'test', icon: null }])
  assert.deepEqual((await s.call(`/guilds?ids=${guildId}`, { user: stranger })).body.guilds, [])
})

test('a manager can read and change settings, and only real changes are logged', async (t) => {
  const s = await setup()
  t.after(s.close)
  assert.equal((await s.call(path)).body.antiscam, true)
  const res = await s.call(path, { patch: { adFilter: true, antiscamAction: 'ban' } })
  assert.equal(res.status, 200)
  assert.equal(s.settings.ad_filter_enabled, 1)
  assert.deepEqual(s.logs, [[{ name: 'adFilter', from: 'false', to: 'true' }]])
  await s.call(path, { patch: { adFilter: true } })
  assert.equal(s.logs.length, 1)
})

test('someone without manage server cannot read or write', async (t) => {
  const s = await setup()
  t.after(s.close)
  assert.equal((await s.call(path, { user: stranger })).status, 404)
  assert.equal((await s.call(path, { user: stranger, patch: { antiscam: false } })).status, 404)
  assert.equal(s.settings.antiscam_enabled, 1)
})

test('bad patches change nothing', async (t) => {
  const s = await setup()
  t.after(s.close)
  const before = { ...s.settings }
  for (const patch of [{}, [], null, { log_channel_id: '1' }, { adFilter: 1 }, { antiscamAction: 'nuke' }, { adFilter: true, toString: true }]) {
    assert.equal((await s.call(path, { patch })).status, 400)
  }
  assert.equal((await s.call(path, { raw: '{' })).status, 400)
  assert.equal((await s.call(path, { raw: 'x'.repeat(5000) })).status, 413)
  assert.deepEqual(s.settings, before)
})

test('writes are rate limited per user and the window slides', async (t) => {
  let time = 1_000_000
  const s = await setup({ writesPerMinute: 2, now: () => time })
  t.after(s.close)
  const patch = { adFilter: true }
  assert.equal((await s.call(path, { patch })).status, 200)
  assert.equal((await s.call(path, { patch })).status, 200)
  assert.equal((await s.call(path, { patch })).status, 429)
  time += 61_000
  assert.equal((await s.call(path, { patch })).status, 200)
})

test('log channels are validated and need manage server', async (t) => {
  const s = await setup()
  t.after(s.close)
  const logPath = `/guilds/${guildId}/logs`
  const channelId = '555555555555555555'
  assert.equal((await s.call(logPath)).status, 200)
  assert.equal((await s.call(logPath, { user: stranger, patch: { category: 'joins', channelId } })).status, 404)
  for (const patch of [{}, { category: 'x', channelId }, { category: 'default', channelId: null }, { category: 'joins', channelId: 'junk' }, { category: 'joins', channelId, extra: 1 }, { category: 'joins', channelId: '999999999999999999' }]) {
    assert.equal((await s.call(logPath, { patch })).status, 400)
  }
  assert.deepEqual(s.moves, [])
  await s.call(logPath, { patch: { category: 'joins', channelId } })
  await s.call(logPath, { patch: { category: 'joins', channelId: null } })
  assert.deepEqual(s.moves, [['joins', channelId], ['joins', null]])
})

test('a failing mod log does not fail the change', async (t) => {
  t.mock.method(console, 'error', () => {})
  const s = await setup({ logChange: async () => Promise.reject(new Error('down')) })
  t.after(s.close)
  assert.equal((await s.call(path, { patch: { spamGuard: true } })).status, 200)
  assert.equal(s.settings.spam_filter_enabled, 1)
})
