import { test } from 'node:test'
import assert from 'node:assert/strict'

import { botSource, handlerSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

function between(start: string, end: string): string {
  const from = src.indexOf(start)
  assert.ok(from >= 0, `expected index.ts to contain: ${start}`)
  const to = src.indexOf(end, from)
  assert.ok(to > from, `expected ${end} after ${start}`)
  return src.slice(from, to)
}

test('ban defaults the appeal option to on unless it is a tempban, and kick has no appeal option at all', () => {
  assert.equal(src.split("getBoolean('appeal') ?? !durationRaw").length - 1, 1)
  assert.equal(src.split("getBoolean('appeal') ?? true").length - 1, 0)
  const kick = handlerSource('kick')
  assert.ok(!/appeal/i.test(kick), 'kick offers no appeals')
})

test('ban builds the appeal offer, then sends the DM, then removes the member', () => {
  const block = handlerSource('ban')
  const offer = block.indexOf('createAppealOffer(')
  const dm = block.indexOf('MOD_ACTION_DM(')
  const remove = block.indexOf('guild.members.ban(')
  assert.ok(offer >= 0 && dm > offer && remove > dm, 'ban: offer, then DM, then removal')
})

test('ban only drops the new appeal and releases the action limit when the removal itself failed', () => {
  const block = handlerSource('ban')
  const remove = block.indexOf('guild.members.ban(')
  const record = block.indexOf('createModCase({', remove)
  assert.ok(remove >= 0 && record > remove)
  const failure = block.slice(remove, record)
  assert.ok(failure.includes('deleteAppeal.run('), 'ban: the failure path drops the appeal')
  assert.ok(failure.includes('modActionLimiter.release('), 'ban: the failure path releases the limit')
  assert.match(failure, /\n    return \{ done: false \}\n/, 'ban: the failure path stops before any bookkeeping')
  assert.equal(block.split('deleteAppeal.run(').length - 1, 1)
  assert.equal(block.split('modActionLimiter.release(').length - 1, 1)
})

test('a failed kick releases the moderator action limit and stops before the case is recorded', () => {
  const kick = handlerSource('kick')
  const remove = kick.indexOf('targetMember.kick(')
  const record = kick.indexOf('createModCase({', remove)
  assert.ok(remove >= 0 && record > remove)
  const failure = kick.slice(remove, record)
  assert.ok(failure.includes('modActionLimiter.release('), 'kick: the failure path releases the limit')
  assert.match(failure, /\n    return\n/, 'kick: the failure path stops before any bookkeeping')
  assert.equal(kick.split('modActionLimiter.release(').length - 1, 1)
})


test('the appeal buttons and reject modal are routed before slash commands are handled', () => {
  const router = after("client.on('interactionCreate'", 2000)
  const button = router.indexOf("isButton() && interaction.customId.startsWith('appeal:')")
  const modal = router.indexOf("isModalSubmit() && interaction.customId.startsWith('appeal:')")
  const slash = router.indexOf('isChatInputCommand()')
  assert.ok(button >= 0 && modal > button && slash > modal)
})

test('a reviewer has to be in the right server, hold the matching permission, and the appeal must still be pending', () => {
  const block = after('function reviewerProblem', 1000)
  assert.ok(block.includes('appeal.guild_id'))
  assert.ok(block.includes('permissionForAction(appeal.action)'))
  assert.ok(block.includes("appeal.status !== 'submitted'"))
})

test('a decision is claimed before the unban, and put back if the unban fails', () => {
  const block = after('async function finishAppeal', 4000)
  const claim = block.indexOf('resolveAppeal.run(')
  const unban = block.indexOf('bans.remove(')
  const revert = block.indexOf('revertAppeal.run(')
  assert.ok(claim >= 0 && unban > claim && revert > unban)
  assert.ok(block.includes('RESTJSONErrorCodes.UnknownBan'), 'an already-lifted ban is not treated as a failure')
})

test('/appeal submit only uses appeals offered through this server and posts for review before marking it submitted', () => {
  const block = after('export async function handleAppeal(', 6000)
  assert.ok(block.includes('throughThisServer'))
  const post = block.indexOf('logChannel')
  const send = block.indexOf('.send(', post)
  const mark = block.indexOf('submitAppeal.run(')
  assert.ok(post >= 0 && send > post && mark > send)
  assert.ok(block.includes('sent.delete()'), 'the review post is removed if the submit lost a race')
})

test('/config refuses an appeals server that is this server or one the bot is not in', () => {
  const block = after("sub === 'setappealserver'", 3500)
  assert.ok(block.includes('invite.guild.id === guild.id'))
  assert.ok(block.includes('client.guilds.cache.has(invite.guild.id)'))
})
