import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AUTO_APPEAL_MAX_BURST, shouldOfferBurstAppeal } from '../src/appeals.js'
import { JOIN_GATE_KICK_DM } from '../src/util.js'

import { botSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

test('a join gate kick offers appeals for a small burst and not for a raid', () => {
  assert.equal(AUTO_APPEAL_MAX_BURST, 10)
  assert.deepEqual([0, 1, 5, 10, 11, 50].map(shouldOfferBurstAppeal), [false, true, true, true, false, false])
})

test('the join gate DM names the server and says why the account was removed', () => {
  const text = JOIN_GATE_KICK_DM('Cool Server')
  assert.ok(text.includes('**Cool Server**'))
  assert.match(text, /new/)
  assert.match(text, /raid/)
})

test('antiscam only offers an appeal when it was going to DM the user about a ban or kick', () => {
  const block = after('async function applyScamAction', 3200)
  const gate = block.indexOf("settings.antiscam_dm_before_action) {")
  const offer = block.indexOf('createAppealOffer(')
  const dm = block.indexOf('COMPROMISED_ACCOUNT_DM(')
  const removal = block.indexOf('.ban({')
  assert.ok(gate >= 0 && offer > gate && dm > offer && removal > dm, 'offer inside the DM branch, then the DM, then the removal')
  assert.ok(block.includes("actionTaken !== 'alert_only' && actionTaken !== 'skipped_hierarchy'"))
  assert.ok(block.includes('appealOfferText(offer)'))
})

test('antiscam drops the appeal if the ban or kick did not happen, and tracks success', () => {
  const block = after('async function applyScamAction', 3200)
  assert.ok(block.includes('removed = await member'))
  assert.ok(block.includes("offer.state === 'offered' && !removed"))
})

test('antiscam only mentions the appeal in its log when one was actually offered', () => {
  const block = after('async function applyScamAction', 6500)
  assert.ok(block.includes("...(offer.state === 'offered' ? appealFields(offer, dmSent) : [])"))
})

test('join gate offers appeals only for a small burst, DMs only when one is offered, and kicks after the DM', () => {
  const block = after('async function handleJoinGate', 3500)
  assert.ok(block.includes('shouldOfferBurstAppeal(targets.length)'))
  const offer = block.indexOf('createAppealOffer(')
  const dm = block.indexOf('JOIN_GATE_KICK_DM(')
  const kick = block.indexOf('.kick(kickReason)')
  assert.ok(offer >= 0 && dm > offer && kick > dm)
  assert.ok(block.includes("offer.state === 'offered') {\n        await m.user.send("), 'no DM unless an appeal is offered')
  assert.ok(block.includes("!ok && offer.state === 'offered'"), 'the appeal is dropped when the kick fails')
})

test('automatic actions record the bot as the one who took them', () => {
  assert.equal(src.split("moderatorId: client.user?.id ?? 'automod'").length - 1, 2)
})
