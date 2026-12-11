import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Collection } from 'discord.js'
import { initDb } from '../src/db.js'
import { LogChannelCache } from '../src/logchannelcache.js'
import { recordAutomodCase } from '../src/automodcase.js'
import { purgeMessages } from '../src/purge.js'

const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')

test('the log channel cache remembers a channel until it is invalidated by id or by guild', () => {
  const cache = new LogChannelCache<{ id: string }>()
  assert.equal(cache.get('g1:moderation'), undefined)
  cache.set('g1:moderation', { id: 'c1' })
  cache.set('g1:messages', { id: 'c2' })
  cache.set('g2:moderation', { id: 'c1' })
  cache.set('g3:moderation', null)
  assert.deepEqual(cache.get('g1:moderation'), { id: 'c1' })
  assert.equal(cache.get('g3:moderation'), null)

  cache.invalidateChannel('c1')
  assert.equal(cache.get('g1:moderation'), undefined)
  assert.equal(cache.get('g2:moderation'), undefined)
  assert.deepEqual(cache.get('g1:messages'), { id: 'c2' })

  cache.invalidateGuild('g1')
  assert.equal(cache.get('g1:messages'), undefined)
  assert.equal(cache.get('g3:moderation'), null, 'other servers are untouched')
})

test('a channel that could not be found is remembered for a minute, then looked up again', () => {
  let now = 1_000
  const cache = new LogChannelCache<{ id: string }>(60_000, () => now)
  cache.markMissing('g1:moderation')
  assert.equal(cache.get('g1:moderation'), null)
  now += 59_999
  assert.equal(cache.get('g1:moderation'), null)
  now += 2
  assert.equal(cache.get('g1:moderation'), undefined)
})

test('setting a channel clears a remembered miss, and invalidating a guild clears misses too', () => {
  let now = 0
  const cache = new LogChannelCache<{ id: string }>(60_000, () => now)
  cache.markMissing('g1:moderation')
  cache.set('g1:moderation', { id: 'c1' })
  assert.deepEqual(cache.get('g1:moderation'), { id: 'c1' })
  cache.invalidateChannel('c1')
  cache.markMissing('g1:moderation')
  cache.invalidateGuild('g1')
  assert.equal(cache.get('g1:moderation'), undefined)
})

test('modlog drops a cached channel when it is deleted or a send to it fails, and remembers a failed lookup', () => {
  const src = read('modlog.ts')
  assert.match(src, /client\.on\('channelDelete', \(channel\) => logChannelCache\.invalidateChannel\(channel\.id\)\)/)
  const lookup = src.indexOf('client.channels.fetch(channelId)')
  assert.ok(src.indexOf('logChannelCache.markMissing(key)', lookup) > lookup)
  const send = src.indexOf('ch.send({ embeds: [e] })')
  assert.ok(src.indexOf('logChannelCache.invalidateChannel(ch.id)', send) > send)
})

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-automod-'))
  return { dir, db: initDb(path.join(dir, 'data.sqlite')) }
}

const bot = { id: 'bot1', username: 'Basileus' }

test('an automod removal becomes a case from the bot, and the appeal points at that case', () => {
  const { dir, db } = tmpDb()
  const appealId = db.insertAppeal({ guild_id: 'g1', user_id: 'u1', action: 'ban', action_reason: 'Automated: scam', moderator_id: 'bot1', created_at_ms: 1 })
  const n = recordAutomodCase(db, {
    guildId: 'g1',
    action: 'ban',
    target: { id: 'u1', username: 'alice' },
    reason: 'Automated: scam',
    bot,
    appealId,
    now: 5,
  })
  assert.equal(n, 1)
  const row = db.getCaseByNumber.get('g1', 1) as any
  assert.deepEqual(
    [row.action_type, row.target_id, row.target_tag, row.moderator_id, row.moderator_tag, row.reason, row.source],
    ['ban', 'u1', 'alice', 'bot1', 'Basileus', 'Automated: scam', 'bot'],
  )
  assert.equal((db.getAppeal.get(appealId) as any).case_number, 1)
  db.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('without an appeal the case is still recorded, and numbering continues the server sequence', () => {
  const { dir, db } = tmpDb()
  db.createModCase({ guild_id: 'g1', action_type: 'ban', target_id: 'x', target_tag: 'x', moderator_id: 'm', moderator_tag: 'm', reason: 'r', created_at_ms: 1 })
  const n = recordAutomodCase(db, { guildId: 'g1', action: 'kick', target: { id: 'u2', username: 'bob' }, reason: 'Join gate: burst', bot, appealId: null })
  assert.equal(n, 2)
  assert.equal((db.getCaseByNumber.get('g1', 2) as any).action_type, 'kick')
  db.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a failing case write or appeal link never throws out of the automod action', () => {
  const input = { guildId: 'g1', action: 'ban' as const, target: { id: 'u1', username: 'a' }, reason: 'r', bot, appealId: 7 }
  const setAppealCase = { run: () => undefined }
  assert.equal(
    recordAutomodCase({ createModCase: () => { throw new Error('db locked') }, setAppealCase }, input),
    null,
  )
  assert.equal(
    recordAutomodCase({ createModCase: () => 4, setAppealCase: { run: () => { throw new Error('gone') } } }, input),
    4,
  )
})

test('antiscam and the join gate record a case only after the removal succeeded', () => {
  const scam = read('scamscan.ts')
  const dropped = scam.indexOf('deleteAppeal.run(offer.id)')
  const record = scam.indexOf('recordAutomodCase(', dropped)
  assert.ok(dropped >= 0 && record > dropped)
  assert.match(scam.slice(record - 120, record), /removed &&/)

  const gate = read('joingate.ts')
  const kick = gate.indexOf('.kick(kickReason)')
  const gateRecord = gate.indexOf('recordAutomodCase(', kick)
  assert.ok(kick >= 0 && gateRecord > kick)
  assert.match(gate.slice(kick, gateRecord), /if \(ok\)/)
})

test('/warn answers within the first-response window: the warning is saved, the reply is deferred, then the dm is sent', () => {
  const src = fs.readFileSync(new URL('../src/handlers/warn.ts', import.meta.url), 'utf8')
  const save = src.indexOf('insertWarn.run(')
  const defer = src.indexOf('interaction.deferReply(')
  const dm = src.indexOf('.send(MOD_ACTION_DM')
  const reply = src.indexOf('interaction.editReply(')
  assert.ok(save < defer && defer < dm && dm < reply)
  assert.ok(!/interaction\.reply\(\{\s*embeds: \[\s*embed\s*\.success/.test(src), 'the result is no longer a first reply')
})

function fakeMessage(id: string) {
  return { id, createdTimestamp: Date.now(), pinned: false, author: { id: 'u1' }, delete: async () => {} } as any
}

test('a failing page fetch mid-purge keeps what was already deleted and reports it', async () => {
  let fetches = 0
  const channel = {
    messages: {
      fetch: async () => {
        fetches++
        if (fetches === 2) throw new Error('Missing Access')
        const coll = new Collection<string, any>()
        for (const m of [fakeMessage('1'), fakeMessage('2')]) coll.set(m.id, m)
        return coll
      },
    },
    bulkDelete: async (ids: string[]) => new Collection<string, any>(ids.map((id) => [id, {}])),
  } as any

  const result = await purgeMessages(channel, { amount: 10, includePinned: false, deleteOld: false })

  assert.equal(result.fetchFailed, true)
  assert.equal(result.bulkDeleteFailed, false)
  assert.equal(result.deleted, 2)
  assert.deepEqual(result.messages.map((m) => m.id), ['1', '2'])
  assert.equal(fetches, 2, 'it stops instead of retrying')
})

test('a purge that fails on its very first fetch returns an empty result instead of throwing', async () => {
  const channel = { messages: { fetch: async () => { throw new Error('nope') } }, bulkDelete: async () => new Collection() } as any
  const result = await purgeMessages(channel, { amount: 5, includePinned: false, deleteOld: false })
  assert.equal(result.fetchFailed, true)
  assert.equal(result.deleted, 0)
  assert.deepEqual(result.messages, [])
})

test('the purge handler reports a failed fetch in both the confirmation and the log', () => {
  const src = fs.readFileSync(new URL('../src/handlers/purge.ts', import.meta.url), 'utf8')
  assert.ok(src.includes('result.bulkDeleteFailed || result.fetchFailed'))
  assert.equal(src.split('result.fetchFailed').length - 1, 3)
})
