import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EmbedBuilder } from 'discord.js'
import { botActionError } from '../src/botcheck.js'
import { logField } from '../src/messagehelpers.js'
import { handlerSource } from './helpers/source.js'

const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')

test('logField never returns something discord would reject as an empty embed field', () => {
  assert.equal(logField('hello', 'missing'), 'hello')
  assert.equal(logField(null, '(unknown / uncached)'), '(unknown / uncached)')
  assert.equal(logField(undefined, 'missing'), 'missing')
  assert.equal(logField('', 'missing'), '(no text)')
  assert.equal(logField('  \n ', 'missing'), '(no text)')
  assert.equal(logField('x'.repeat(2000), 'missing').length, 1024)
})

test('logField output always has text and fits the 1024 limit, whatever the message held', () => {
  for (const content of ['', '   ', null, undefined, 'text', 'y'.repeat(5000)]) {
    const value = logField(content, '(unknown / uncached)')
    assert.ok(value.trim().length >= 1 && value.length <= 1024)
    const field = new EmbedBuilder().addFields({ name: 'Content', value }).toJSON().fields![0]
    assert.equal(field.value, value)
  }
})

test('the message log routes every content field through logField', () => {
  const log = read('messagelog.ts')
  assert.ok(log.includes("logField(content, '(unknown / uncached)')"), 'delete content')
  assert.ok(log.includes("logField(oldContent, '(unknown / uncached)')"), 'edit before')
  assert.ok(log.includes("logField(newContent, '(no text)')"), 'edit after')
  assert.ok(!/\?\? '\(unknown \/ uncached\)'\)\.slice/.test(log), 'no raw ?? fallback is left in a field')
})

test('edits of messages sent by bots never reach the scan, even when the message arrived as a partial', () => {
  const log = read('messagelog.ts')
  const fetchAt = log.indexOf('newMsg.fetch()')
  const guard = log.indexOf('fullNewMsg?.author?.bot', fetchAt)
  const scan = log.indexOf('scanMessage(fullNewMsg', fetchAt)
  assert.ok(fetchAt >= 0 && guard > fetchAt && scan > guard, 'the bot check sits between the fetch and the scan')
  const scanFn = read('messagescan.ts')
  const start = scanFn.indexOf('export async function scanMessage')
  assert.match(scanFn.slice(start, start + 200), /!msg\.author \|\| msg\.author\.bot/)
})

const fakeGuild = (opts: { me?: { has: boolean } | null; fetched?: { has: boolean } | null }) =>
  ({
    members: {
      me: opts.me ? { permissions: { has: () => opts.me!.has } } : null,
      fetchMe: async () => {
        if (!opts.fetched) throw new Error('no')
        return { permissions: { has: () => opts.fetched!.has } }
      },
    },
  }) as any

test('botActionError reports a missing permission before it looks at the target', async () => {
  const guild = fakeGuild({ me: { has: false } })
  const msg = await botActionError(guild, { bannable: true } as any, 'ban')
  assert.match(msg!, /Ban Members/)
  assert.match((await botActionError(guild, null, 'kick'))!, /Kick Members/)
})

test('botActionError blocks a target the bot cannot ban or kick and lets everything else through', async () => {
  const guild = fakeGuild({ me: { has: true } })
  assert.match((await botActionError(guild, { bannable: false, kickable: true } as any, 'ban'))!, /can't ban/)
  assert.match((await botActionError(guild, { bannable: true, kickable: false } as any, 'kick'))!, /can't kick/)
  assert.equal(await botActionError(guild, { bannable: true, kickable: false } as any, 'ban'), null)
  assert.equal(await botActionError(guild, { bannable: false, kickable: true } as any, 'kick'), null)
  assert.equal(await botActionError(guild, null, 'ban'), null)
})

test('botActionError falls back to fetching the bot member, and passes when that fails too', async () => {
  assert.match((await botActionError(fakeGuild({ fetched: { has: false } }), null, 'ban'))!, /Ban Members/)
  assert.equal(await botActionError(fakeGuild({ fetched: { has: true } }), null, 'ban'), null)
  assert.equal(await botActionError(fakeGuild({}), null, 'ban'), null)
})

test('ban and kick check the bot side before anything is sent to the target', () => {
  for (const [name, call] of [['ban', "botActionError(guild, banTargetMember, 'ban')"], ['kick', "botActionError(guild, targetMember, 'kick')"]] as const) {
    const src = handlerSource(name)
    const check = src.indexOf(call)
    const limit = src.indexOf('modActionLimitError(')
    const dm = src.indexOf('.send(')
    assert.ok(check >= 0 && check < limit && limit < dm, `${name}: bot check, then the limit, then the DM`)
  }
})

test('ban and kick log what failed instead of swallowing it, and keep bookkeeping out of the removal try block', () => {
  for (const [name, removal] of [['ban', 'guild.members.ban('], ['kick', 'targetMember.kick(']] as const) {
    const src = handlerSource(name)
    assert.ok(!/catch \{/.test(src), `${name}: no catch without the error`)
    const removeAt = src.indexOf(removal)
    const caseAt = src.indexOf('createModCase({', removeAt)
    assert.ok(src.slice(removeAt, caseAt).includes('} catch (err) {'), `${name}: the removal has its own catch`)
    assert.ok(src.slice(removeAt, caseAt).includes(`console.error(\`[${name}] could not ${name}`), `${name}: removal failures are logged`)
    assert.ok(src.slice(caseAt).includes('} catch (err) {'), `${name}: a failed case write is caught separately`)
  }
})
