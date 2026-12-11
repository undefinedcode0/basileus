import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Colors, MessagePayload } from 'discord.js'
import { StampedEmbed, embed } from '../src/embed.js'
import { buildHelpEmbed } from '../src/help.js'
import { botSource } from './helpers/source.js'

const last = (e: StampedEmbed) => {
  const fields = e.toJSON().fields ?? []
  return fields[fields.length - 1]
}

test('the time line is always the last field, whatever order the caller chained things in', () => {
  const early = new StampedEmbed().addFields({ name: 'a', value: 'b' }).setTitle('t')
  const late = new StampedEmbed().setTitle('t').addFields({ name: 'a', value: 'b' }, { name: 'c', value: 'd' })
  for (const e of [early, late]) {
    const fields = e.toJSON().fields ?? []
    assert.equal(fields[fields.length - 1]!.name, '\u200b')
    assert.match(fields[fields.length - 1]!.value, /^-# <t:\d+:f>$/)
  }
  assert.deepEqual((late.toJSON().fields ?? []).map((f) => f.name), ['a', 'c', '\u200b'])
})

test('an embed with no fields still gets the line, and it is the only field', () => {
  assert.deepEqual((new StampedEmbed().setTitle('x').toJSON().fields ?? []).map((f) => f.name), ['\u200b'])
})

test('the time is when the embed is serialized, or the time it was pinned to', () => {
  const before = Math.floor(Date.now() / 1000)
  const value = last(new StampedEmbed().setTitle('x'))!.value
  const at = Number(/<t:(\d+):f>/.exec(value)![1])
  assert.ok(at >= before && at <= before + 2)
  assert.equal(last(new StampedEmbed().stampAt(5_000_000))!.value, '-# <t:5000:f>')
})

test('serializing never changes the builder, so sending twice does not stack lines', () => {
  const e = new StampedEmbed().addFields({ name: 'a', value: 'b' })
  e.toJSON()
  e.toJSON()
  assert.equal((e.toJSON().fields ?? []).length, 2)
  assert.equal((e.data.fields ?? []).length, 1)
})

test('an embed already at discord limit of 25 fields goes out unchanged', () => {
  const e = new StampedEmbed().addFields(Array.from({ length: 25 }, (_, i) => ({ name: `f${i}`, value: 'v' })))
  const fields = e.toJSON().fields ?? []
  assert.equal(fields.length, 25)
  assert.ok(!fields.some((f) => f.name === '\u200b'))
})

test('a 24 field embed still gets its line and lands exactly on the limit', () => {
  const e = new StampedEmbed().addFields(Array.from({ length: 24 }, (_, i) => ({ name: `f${i}`, value: 'v' })))
  assert.equal((e.toJSON().fields ?? []).length, 25)
})

test('an embed that already ends with a time line does not get a second one', () => {
  const e = new StampedEmbed().addFields({ name: 'a', value: 'b' }, { name: '\u200b', value: '-# <t:1:f>' })
  assert.equal((e.toJSON().fields ?? []).filter((f) => f.name === '\u200b').length, 1)
})

test('the reply factories keep their colours and get the line', () => {
  assert.equal(embed.success('t').toJSON().color, Colors.Green)
  assert.equal(embed.error('t').toJSON().color, Colors.Red)
  assert.equal(embed.info('t').toJSON().color, Colors.Blurple)
  assert.equal(embed.warning('t').toJSON().color, Colors.Yellow)
  assert.equal(embed.info('title', 'body').toJSON().description, 'body')
  for (const e of [embed.success('t'), embed.error('t'), embed.info('t'), embed.warning('t')]) assert.equal(last(e)!.name, '\u200b')
})

test('the help embed ends with the line too', () => {
  const fields = buildHelpEmbed().toJSON().fields ?? []
  assert.match(fields[fields.length - 1]!.value, /^-# <t:\d+:f>$/)
})

test('no embed in the bot still uses the old built-in timestamp', () => {
  assert.ok(!botSource.includes('.setTimestamp('))
})

test('the pagers, appeals and help each build their embed with the stamping class', () => {
  for (const file of ['casepager', 'filterpager', 'appeals', 'help']) {
    const text = fs.readFileSync(new URL(`../src/${file}.ts`, import.meta.url), 'utf8')
    assert.ok(text.includes('new StampedEmbed()'), file)
    assert.ok(!text.includes('new EmbedBuilder()'), `${file} no longer builds a plain embed`)
  }
})

test('discord.js really serializes our embeds through toJSON when it builds the message it sends', () => {
  const target: any = { client: { options: {} }, isTextBased: () => true }
  const e = embed.success('Done').addFields({ name: 'User', value: 'someone' })
  const body: any = new MessagePayload(target, { embeds: [e, new StampedEmbed().setTitle('second')] }).resolveBody().body
  for (const sent of body.embeds) {
    const fields = sent.fields as Array<{ name: string; value: string }>
    assert.equal(fields[fields.length - 1]!.name, '\u200b')
    assert.match(fields[fields.length - 1]!.value, /^-# <t:\d+:f>$/)
  }
  assert.deepEqual(body.embeds[0].fields.map((f: any) => f.name), ['User', '\u200b'])
})
