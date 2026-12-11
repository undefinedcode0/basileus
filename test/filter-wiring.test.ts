import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

import { botSource, handlerSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

test('edited messages run through the same scan as new ones', () => {
  assert.match(after("client.on('messageUpdate'", 3000), /scanMessage\(fullNewMsg, settings\)/)
  assert.match(after('async function handleMessage', 400), /scanMessage\(msg, settings\)/)
  const scan = after('async function scanMessage', 450)
  for (const name of ['handlePotentialScam', 'handleWordFilter', 'handleAutomodMessage']) assert.ok(scan.includes(name), name)
})

test('/wordfilter checks Manage Server in the handler, not just in the command defaults', () => {
  const wordfilter = handlerSource('wordfilter')
  const start = wordfilter.indexOf('export async function handleWordfilter')
  assert.ok(start >= 0)
  assert.match(wordfilter.slice(start, start + 400), /Flags\.ManageGuild/)
})

test('/case edit checks Moderate Members in the handler', () => {
  assert.match(after("if (sub === 'edit') {", 250), /Flags\.ModerateMembers/)
})

test('only an unknown-invite error counts as a foreign invite, other lookup failures are skipped', () => {
  assert.match(after('async function inviteGuildId', 900), /RESTJSONErrorCodes\.UnknownInvite/)
  assert.match(after('const owner = await inviteGuildId', 120), /owner !== undefined/)
})

test('/wordfilter addwords validates every pattern before it inserts any, and inserts them in one transaction', () => {
  const block = after("if (sub === 'addwords')", 4500)
  assert.ok(block.includes('planWordAdd('))
  const validate = block.indexOf('validateRegexSafety(')
  const insert = block.indexOf('db.transaction(')
  assert.ok(validate >= 0 && insert > validate, 'validation has to come before the insert transaction')
  assert.ok(block.includes('invalidateWordFilterCache'))
})

test('a word filter hit deletes, records a warning, then times out only a user the bot can moderate', () => {
  const block = after('async function handleWordFilter', 4000)
  const del = block.indexOf('msg.delete()')
  const warn = block.indexOf('insertWarn.run(')
  const timeout = block.indexOf('member.timeout(')
  assert.ok(del >= 0 && warn > del && timeout > warn, 'delete, then warn, then timeout')
  assert.match(block, /shouldTimeout\(strikes\) && member\?\.moderatable/)
  assert.ok(block.includes('shouldDm('))
  assert.ok(block.includes('WORD_FILTER_WARN_DM('))
})

test('the build script uses the same planner as the slash command', () => {
  const script = fs.readFileSync(new URL('../scripts/build-wordfilter.ts', import.meta.url), 'utf8')
  assert.ok(script.includes('planWordAdd('))
})
