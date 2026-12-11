import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDb } from '../src/db.js'
import { automodCommand } from '../src/commands.js'
import {
  AUTOMOD_FEATURES,
  AUTOMOD_FEATURE_LABELS,
  describeExemptions,
  isAutomodFeature,
  isChannelExempt,
} from '../src/automod.js'

import { botSource, handlerSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

test('a channel is exempt for the feature it was exempted from, and for nothing else', () => {
  const ex = { ads: ['trade'] }
  assert.equal(isChannelExempt(ex, 'ads', 'trade'), true)
  assert.equal(isChannelExempt(ex, 'ads', 'general'), false)
  assert.equal(isChannelExempt(ex, 'invites', 'trade'), false)
  assert.equal(isChannelExempt({}, 'ads', 'trade'), false)
})

test('a thread or forum post is exempt when the channel it sits in is', () => {
  const ex = { ads: ['market-forum'] }
  assert.equal(isChannelExempt(ex, 'ads', 'thread-123', 'market-forum'), true)
  assert.equal(isChannelExempt(ex, 'ads', 'thread-123', 'some-other-channel'), false)
  assert.equal(isChannelExempt(ex, 'ads', 'thread-123', null), false)
  assert.equal(isChannelExempt(ex, 'ads', 'thread-123', undefined), false)
})

test('the exemptable features are the five message filters plus vote mute, each with a name', () => {
  assert.deepEqual([...AUTOMOD_FEATURES], ['ads', 'invites', 'mentions', 'spam', 'links', 'votemute'])
  for (const f of AUTOMOD_FEATURES) assert.ok(AUTOMOD_FEATURE_LABELS[f].length > 0, f)
  assert.equal(isAutomodFeature('ads'), true)
  for (const bad of ['', 'words', 'Ads', 'constructor']) assert.equal(isAutomodFeature(bad), false, bad)
})

test('the status text lists exempt channels per feature, or says there are none', () => {
  assert.equal(describeExemptions({}), '*none*')
  assert.equal(describeExemptions({ ads: [] }), '*none*')
  const text = describeExemptions({ ads: ['1', '2'], mentions: ['3'] })
  assert.ok(text.includes('**ads**: <#1> <#2>') && text.includes('**mentions**: <#3>'))
  assert.ok(!text.includes('invites'))
})

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-exempt-'))
  return { d: initDb(path.join(dir, 'a.sqlite')), dir, file: path.join(dir, 'a.sqlite') }
}

test('exemptions can be added, repeated, listed and removed, per server', () => {
  const { d, dir } = freshDb()
  assert.deepEqual(d.getAutomodExemptions('g1'), {})

  assert.equal(d.addAutomodExemption('g1', 'ads', 'c1'), true)
  assert.equal(d.addAutomodExemption('g1', 'ads', 'c1'), false)
  assert.equal(d.addAutomodExemption('g1', 'ads', 'c2'), true)
  assert.equal(d.addAutomodExemption('g1', 'mentions', 'c1'), true)
  assert.equal(d.addAutomodExemption('g2', 'ads', 'other'), true)
  assert.deepEqual(d.getAutomodExemptions('g1'), { ads: ['c1', 'c2'], mentions: ['c1'] })

  assert.equal(d.removeAutomodExemption('g1', 'ads', 'c1'), true)
  assert.equal(d.removeAutomodExemption('g1', 'ads', 'c1'), false)
  assert.deepEqual(d.getAutomodExemptions('g1'), { ads: ['c2'], mentions: ['c1'] })
  assert.deepEqual(d.getAutomodExemptions('g2'), { ads: ['other'] })
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('exemptions survive a restart', () => {
  const { d, dir, file } = freshDb()
  d.addAutomodExemption('g1', 'invites', 'c9')
  d.db.close()
  const again = initDb(file)
  assert.deepEqual(again.getAutomodExemptions('g1'), { invites: ['c9'] })
  again.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/automod exempt and unexempt take a feature choice and a text, announcement or forum channel', () => {
  const subs = (automodCommand.toJSON() as any).options as any[]
  for (const name of ['exempt', 'unexempt']) {
    const sub = subs.find((o) => o.name === name)
    assert.ok(sub, name)
    const feature = sub.options.find((o: any) => o.name === 'feature')
    assert.deepEqual(feature.choices.map((c: any) => c.value), [...AUTOMOD_FEATURES])
    const channel = sub.options.find((o: any) => o.name === 'channel')
    assert.deepEqual([...channel.channel_types].sort((a, b) => a - b), [0, 5, 15])
    assert.ok(sub.description.length <= 100)
  }
  assert.ok((automodCommand.toJSON() as any).description.length <= 100)
})

test('each message filter checks the channel exemption before it acts', () => {
  const block = after('async function handleAutomodMessage', 4500)
  for (const feature of ['invites', 'ads', 'mentions']) assert.ok(block.includes(`!exempt('${feature}')`), feature)
  assert.ok(block.includes('msg.channel.parentId'))
})

test('/automod status shows the exempt channels', () => {
  assert.ok(handlerSource('automod').includes('describeExemptions('))
})

test('the spam guard runs after the word filter, skips mods and exempt channels, and is off unless enabled', () => {
  const scan = after('async function scanMessage', 400)
  const order = ['handleWordFilter', 'handleSpamWatch', 'handleAutomodMessage'].map((name) => scan.indexOf(name))
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], 'word filter, then spam guard, then automod')

  const block = after('async function handleSpamWatch', 1500)
  assert.ok(block.includes('!settings.spam_filter_enabled'))
  assert.ok(block.includes('isAutomodExempt(member)'))
  assert.ok(block.includes("'spam', msg.channel.id, msg.channel.parentId"))
})

test('/ban and /kick check the mod action limit before replying, and give the slot back if the action fails', () => {
  for (const [command, action] of [['kick', 'Kicking'], ['ban', 'Banning']]) {
    const block = handlerSource(command)
    const limit = block.indexOf('modActionLimitError(')
    assert.ok(limit > 0, `${command} checks the limit`)
    assert.ok(limit < block.indexOf(`${action} $`), `${command} checks it before the working reply`)
    assert.ok(block.includes('modActionLimiter.release('), `${command} releases the slot on failure`)
  }
})

test('only the server owner can change the mod action limit, and the owner is never limited', () => {
  const set = after("if (sub === 'modlimit')", 400)
  assert.ok(set.includes('actor.id !== guild.ownerId'))
  assert.ok(after('async function modActionLimitError', 400).includes('actor.id === guild.ownerId'))
})
