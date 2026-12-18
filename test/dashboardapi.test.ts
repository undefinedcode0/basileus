import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initDb } from '../src/db.js'
import { listCases } from '../src/casesview.js'
import { createWordOps } from '../src/wordops.js'
import type { AddressInfo } from 'node:net'
import { createDashboardServer, type Change, type DashboardColumns, type DashboardDeps } from '../src/dashboardapi.js'

const secret = 's'.repeat(32)
const admin = '111111111111111111'
const stranger = '222222222222222222'
const listed = '666666666666666666'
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
  const edits: unknown[] = []
  const ops = createWordOps(initDb(':memory:'))
  const server = createDashboardServer({
    secret,
    requestAction: async (_g, _u, request) => (request.targetId === '999999999999999999' ? 'nope' : null),
    getTranscripts: async () => ({ enabled: false }),
    setTranscripts: async () => {},
    getWords: ops.list,
    getCases: (_g, _u, query) => query,
    editWords: (g, u, _n, edit) => ops.edit(g, u, edit),
    getLogs: async () => ({ channels: [], logs: { default: null, moderation: null, messages: null, automod: null, joins: null, members: null } }),
    setLog: async (_g, _u, _n, key, channelId) => {
      if (channelId === '999999999999999999') return 'nope'
      moves.push([key, channelId])
      return null
    },
    manager: async (g, u) =>
      g === guildId && (u === admin || u === listed)
        ? { guild: { id: g, name: 'test', icon: null }, username: u === admin ? 'admin' : 'listed', role: u === admin ? 'manager' : 'listed' }
        : null,
    listedGuilds: (u) => (u === listed ? [guildId] : []),
    getAccess: () => [],
    editAccess: async (_g, _u, _n, edit) => {
      edits.push(edit)
      return 'add' in edit && edit.add === '999999999999999999' ? { problem: 'nope' } : { summary: 'ok' }
    },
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

  return { call, settings, logs, moves, edits, close: () => void server.close() }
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
  assert.deepEqual(res.body.guilds, [{ id: guildId, name: 'test', icon: null, role: 'manager' }])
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

test('words can be added and removed, and bad edits change nothing', async (t) => {
  const s = await setup()
  t.after(s.close)
  const wordPath = `/guilds/${guildId}/words`
  assert.equal((await s.call(wordPath, { user: stranger, patch: { add: 'apple', label: 'fruit' } })).status, 404)
  for (const patch of [{}, { add: 'apple' }, { add: 'a', label: 'x', remove: 'b' }, { pattern: '.*' }, { removeId: 1.5 }, { removeId: 999 }]) {
    assert.equal((await s.call(wordPath, { patch })).status, 400)
  }
  assert.deepEqual((await s.call(wordPath)).body.filters, [])
  const added = await s.call(wordPath, { patch: { add: 'apple, banana', label: 'fruit' } })
  assert.equal(added.status, 200)
  const text = () => s.call(wordPath).then((r) => r.body.filters.map((f: { text: string }) => f.text).join())
  assert.match(await text(), /apple/)
  assert.equal((await s.call(wordPath, { patch: { remove: 'apple' } })).status, 200)
  assert.doesNotMatch(await text(), /apple/)
  const [first] = (await s.call(wordPath)).body.filters
  assert.equal((await s.call(wordPath, { patch: { removeId: first.id } })).status, 200)
})

test('case filters are validated, read only and need manage server', async (t) => {
  const s = await setup()
  t.after(s.close)
  const casePath = `/guilds/${guildId}/cases`
  assert.equal((await s.call(casePath, { user: stranger })).status, 404)
  assert.equal((await s.call(casePath, { patch: {} })).status, 404)
  for (const bad of ['action=nuke', 'member=1', 'from=yesterday', 'page=-1', 'to=2026-99-99']) {
    assert.equal((await s.call(`${casePath}?${bad}`)).status, 400)
  }
  const res = await s.call(`${casePath}?action=ban&page=2&to=2026-01-01`)
  assert.deepEqual(res.body, { page: 2, member: null, moderator: null, action: 'ban', from: null, to: Date.parse('2026-01-02') })
})

test('cases are filtered to one server', () => {
  const store = initDb(':memory:')
  const base = { target_tag: 't', moderator_tag: 'm', reason: 'r', created_at_ms: 5, action_type: 'ban' as const, target_id: '1', moderator_id: '2' }
  store.createModCase({ ...base, guild_id: 'a' })
  store.createModCase({ ...base, guild_id: 'b' })
  const all = { page: 0, member: null, moderator: null, action: null, from: null, to: null }
  assert.equal(listCases(store, 'a', all).total, 1)
  assert.equal(listCases(store, 'a', { ...all, action: 'kick' }).total, 0)
})

test('member action requests are validated and need manage server', async (t) => {
  const s = await setup()
  t.after(s.close)
  const path = `/guilds/${guildId}/actions`
  const target = '555555555555555555'
  const good = { action: 'warn', targetId: target, reason: 'spam' }
  assert.equal((await s.call(path, { user: stranger, patch: good })).status, 404)
  assert.equal((await s.call(path)).status, 404)
  for (const patch of [{}, { ...good, action: 'nuke' }, { ...good, targetId: '1' }, { ...good, reason: ' ' }, { ...good, reason: 'x'.repeat(401) }, { ...good, extra: 1 }, { ...good, duration: 5 }]) {
    assert.equal((await s.call(path, { patch })).status, 400)
  }
  assert.equal((await s.call(path, { patch: { ...good, targetId: '999999999999999999' } })).status, 400)
  assert.deepEqual((await s.call(path, { patch: { ...good, action: 'timeout', duration: '10m' } })).body, { requested: true })
})

test('a listed user sees the server and only the sections they may use', async (t) => {
  const s = await setup()
  t.after(s.close)
  const base = `/guilds/${guildId}`
  const channelId = '555555555555555555'
  assert.deepEqual((await s.call('/guilds?ids=', { user: listed })).body.guilds, [{ id: guildId, name: 'test', icon: null, role: 'listed' }])
  for (const section of ['settings', 'words', 'access']) assert.equal((await s.call(`${base}/${section}`, { user: listed })).status, 403)
  assert.equal((await s.call(`${base}/settings`, { user: listed, patch: { antiscam: false } })).status, 403)
  assert.equal((await s.call(`${base}/words`, { user: listed, patch: { add: 'apple', label: 'fruit' } })).status, 403)
  assert.equal((await s.call(`${base}/logs`, { user: listed, patch: { category: 'joins', channelId } })).status, 403)
  assert.equal((await s.call(`${base}/transcripts`, { user: listed, patch: { enabled: true } })).status, 403)
  assert.equal(s.settings.antiscam_enabled, 1)
  assert.deepEqual(s.moves, [])
  for (const section of ['cases', 'logs', 'transcripts']) assert.equal((await s.call(`${base}/${section}`, { user: listed })).status, 200)
  assert.deepEqual((await s.call(`${base}/logs`, { user: listed })).body.logs, {})
  assert.equal((await s.call(`${base}/actions`, { user: listed, patch: { action: 'warn', targetId: channelId, reason: 'spam' } })).status, 200)
})

test('the access list is managed by managers only and edits are validated', async (t) => {
  const s = await setup()
  t.after(s.close)
  const accessPath = `/guilds/${guildId}/access`
  const target = '555555555555555555'
  assert.equal((await s.call(accessPath, { user: stranger })).status, 404)
  assert.equal((await s.call(accessPath, { user: listed, patch: { add: listed } })).status, 403)
  for (const patch of [{}, { add: 'x' }, { add: target, remove: target }, { add: target, extra: 1 }, { remove: 5 }]) {
    assert.equal((await s.call(accessPath, { patch })).status, 400)
  }
  assert.deepEqual(s.edits, [])
  assert.equal((await s.call(accessPath, { patch: { add: '999999999999999999' } })).status, 400)
  assert.deepEqual((await s.call(accessPath, { patch: { add: target } })).body, { users: [], summary: 'ok' })
  assert.equal((await s.call(accessPath, { patch: { remove: target } })).status, 200)
  assert.deepEqual(s.edits, [{ add: '999999999999999999' }, { add: target }, { remove: target }])
})

test('a failing mod log does not fail the change', async (t) => {
  t.mock.method(console, 'error', () => {})
  const s = await setup({ logChange: async () => Promise.reject(new Error('down')) })
  t.after(s.close)
  assert.equal((await s.call(path, { patch: { spamGuard: true } })).status, 200)
  assert.equal(s.settings.spam_filter_enabled, 1)
})
