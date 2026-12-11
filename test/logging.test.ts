import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDb } from '../src/db.js'
import { configCommand } from '../src/commands.js'
import { LOG_CATEGORIES, LOG_CATEGORY_DESCRIPTIONS, isLogCategory, resolveLogChannelId } from '../src/logging.js'

import { botSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

test('a category with its own channel uses it, the rest use the default, and nothing set means no logging', () => {
  assert.equal(resolveLogChannelId('moderation', { moderation: 'mod' }, 'default'), 'mod')
  assert.equal(resolveLogChannelId('messages', { moderation: 'mod' }, 'default'), 'default')
  assert.equal(resolveLogChannelId('automod', {}, null), null)
  assert.equal(resolveLogChannelId('messages', { messages: 'msgs' }, null), 'msgs')
})

test('the categories are the five the bot logs to, each described', () => {
  assert.deepEqual([...LOG_CATEGORIES], ['moderation', 'messages', 'automod', 'joins', 'members'])
  for (const c of LOG_CATEGORIES) assert.ok(LOG_CATEGORY_DESCRIPTIONS[c].length > 0, c)
  assert.equal(isLogCategory('messages'), true)
  for (const bad of ['', 'Messages', 'edits', 'constructor', '__proto__']) assert.equal(isLogCategory(bad), false, bad)
})

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-logs-'))
  return { d: initDb(path.join(dir, 'a.sqlite')), dir, file: path.join(dir, 'a.sqlite') }
}

test('a category channel can be set, replaced, read back and cleared, per server', () => {
  const { d, dir } = freshDb()
  assert.deepEqual(d.getLogOverrides('g1'), {})

  d.setLogOverride('g1', 'moderation', 'c1')
  d.setLogOverride('g1', 'messages', 'c2')
  d.setLogOverride('g2', 'moderation', 'other')
  assert.deepEqual(d.getLogOverrides('g1'), { moderation: 'c1', messages: 'c2' })

  d.setLogOverride('g1', 'moderation', 'c9')
  assert.equal(d.getLogOverrides('g1').moderation, 'c9')

  assert.equal(d.clearLogOverride('g1', 'moderation'), true)
  assert.equal(d.clearLogOverride('g1', 'moderation'), false)
  assert.deepEqual(d.getLogOverrides('g1'), { messages: 'c2' })
  assert.deepEqual(d.getLogOverrides('g2'), { moderation: 'other' })
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('category channels survive a restart and an old database simply has none', () => {
  const { d, dir, file } = freshDb()
  d.setLogOverride('g1', 'automod', 'c3')
  d.db.close()
  const again = initDb(file)
  assert.deepEqual(again.getLogOverrides('g1'), { automod: 'c3' })
  assert.deepEqual(again.getLogOverrides('never-configured'), {})
  again.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('setting a category channel does not touch the default log channel', () => {
  const { d, dir } = freshDb()
  d.updateGuildSettings('g1', { log_channel_id: 'default-chan' })
  d.setLogOverride('g1', 'messages', 'c2')
  assert.equal(d.getGuildSettings('g1').log_channel_id, 'default-chan')
  d.clearLogOverride('g1', 'messages')
  assert.equal(d.getGuildSettings('g1').log_channel_id, 'default-chan')
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/config setlog and clearlog offer exactly the log categories, and setlog only takes text channels', () => {
  const subs = (configCommand.toJSON() as any).options as any[]
  const set = subs.find((o) => o.name === 'setlog')
  const clear = subs.find((o) => o.name === 'clearlog')
  assert.ok(set && clear)
  for (const sub of [set, clear]) {
    const category = sub.options.find((o: any) => o.name === 'category')
    assert.equal(category.required, true)
    assert.deepEqual(category.choices.map((c: any) => c.value), [...LOG_CATEGORIES])
  }
  const channel = set.options.find((o: any) => o.name === 'channel')
  assert.deepEqual([channel.required, channel.channel_types], [true, [0]])
  assert.equal(clear.options.length, 1)
  for (const sub of subs) assert.ok(sub.description.length <= 100, sub.name)
})

test('message edits and deletes are logged to the messages category', () => {
  assert.ok(src.includes("getLogChannel(newMsg.guild.id, 'messages')"))
  assert.ok(src.includes("getLogChannel(msg.guild.id, 'messages')"))
})

test('antiscam detections and every automod filter log to the automod category', () => {
  assert.ok(src.includes("getLogChannel(msg.guild.id, 'automod')"))
  for (const title of ['Invite Link Removed', 'Advertisement Removed', 'Mention Spam']) {
    assert.ok(after(`'${title}'`, 900).includes("'automod')"), title)
  }
  assert.ok(after('async function handleWordFilter', 4500).includes("Colors.Red, 'automod')"))
})

test('join gate alerts log to the joins category', () => {
  const block = after('async function handleJoinGate', 5000)
  assert.equal(block.split("'joins',").length - 1, 2)
})

test('moderation is the default category, and appeals are reviewed there', () => {
  assert.match(after('async function getLogChannel', 140), /category: LogCategory = 'moderation'/)
  assert.match(after('async function logModAction', 260), /category: LogCategory = 'moderation'/)
  assert.ok(src.includes('await getLogChannel(appeal.guild_id)'))
})

test('the message cache is switched on by the messages category, not only by the default channel', () => {
  assert.ok(after('function cacheMessage', 300).includes("resolveLogChannelId('messages'"))
})

test('changing a log channel clears every category cached for that server', () => {
  assert.ok(after('function invalidateLogChannelCache', 150).includes('logChannelCache.invalidateGuild(guildId)'))
  assert.ok(after('invalidateGuild(guildId: string)', 300).includes('key.startsWith(prefix)'))
  assert.ok(after("client.on('guildDelete'", 500).includes('invalidateLogChannelCache(guild.id)'))
})

test('/config checks that the bot can write to the channel before saving it', () => {
  const block = after("sub === 'setlogchannel' || sub === 'setlog'", 1400)
  const check = block.indexOf('logChannelProblem(')
  const save = block.indexOf('setLogOverride(')
  assert.ok(check >= 0 && save > check)
})
