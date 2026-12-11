import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initDb } from '../src/db.js'
import { handlerSource } from './helpers/source.js'

const idx = (src: string, marker: string, from = 0) => {
  const at = src.indexOf(marker, from)
  assert.ok(at >= 0, `expected to find: ${marker}`)
  return at
}

test('getWarn finds an active warning by id and server, and nothing once it is removed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-warn-'))
  const d = initDb(path.join(dir, 'data.sqlite'))
  d.insertWarn.run({ guild_id: 'g1', user_id: 'u1', moderator_id: 'mod1', reason: 'x', kind: 'manual', created_at_ms: 1 })
  const id = (d.listWarns.all('g1', 'u1', 10) as Array<{ id: number }>)[0].id
  assert.deepEqual(d.getWarn.get(id, 'g1'), { user_id: 'u1' })
  assert.equal(d.getWarn.get(id, 'g2'), undefined)
  d.deleteWarn.get('mod2', 2, id, 'g1')
  assert.equal(d.getWarn.get(id, 'g1'), undefined)
  d.db.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/slowmode checks View Channel and Manage Channels in the target channel, not server-wide', () => {
  const src = handlerSource('slowmode')
  assert.ok(!src.includes('actor.permissions.has('), 'no server-wide check is left')
  const check = idx(src, 'actor.permissionsIn(')
  assert.match(src.slice(check, check + 200), /ViewChannel[\s\S]*ManageChannels/)
  assert.ok(check < idx(src, 'setRateLimitPerUser(seconds'), 'the check runs before the change')
})

test('a channel /lockdown checks the target channel, while the server lockdown keeps Manage Server', () => {
  const src = handlerSource('lockdown')
  const scope = idx(src, '// channel scope')
  const channelPart = src.slice(scope)
  assert.ok(!channelPart.includes('actor.permissions.has('), 'no server-wide check in channel scope')
  const check = idx(channelPart, 'actor.permissionsIn(')
  assert.match(channelPart.slice(check, check + 200), /ViewChannel[\s\S]*ManageChannels/)
  assert.ok(check < idx(channelPart, 'setChannelLockdown('), 'the check runs before the lockdown')
  assert.match(src.slice(0, scope), /Flags\.ManageGuild/)
})

test('/history and /case lookup need Moderate Members before they read anything', () => {
  const history = handlerSource('history')
  const start = idx(history, 'export async function handleHistory')
  assert.ok(idx(history, 'Flags.ModerateMembers', start) < idx(history, 'listAuditForUser.all', start))
  assert.ok(history.includes('interaction.memberPermissions'))

  const cases = handlerSource('case')
  const lookup = idx(cases, "sub === 'lookup'")
  assert.ok(idx(cases, 'Flags.ModerateMembers', lookup) < idx(cases, 'getCaseByNumber.get', lookup))
})

test('/warn needs the target to be a member and runs the hierarchy check before the warning is saved', () => {
  const src = handlerSource('warn')
  const fetch = idx(src, 'guild.members.fetch(target.id)')
  const hierarchy = idx(src, 'hierarchyError(member, targetMember)')
  const save = idx(src, 'insertWarn.run(')
  assert.ok(fetch < hierarchy && hierarchy < save)
  assert.ok(idx(src, 'That user is not in this server.') < save)
})

test('/untimeout runs the hierarchy check before it removes the timeout', () => {
  const src = handlerSource('untimeout')
  assert.ok(idx(src, 'hierarchyError(actor, targetMember)') < idx(src, 'targetMember.timeout(null'))
})

test('/unwarn and /clearwarnings refuse to touch the moderator\'s own warnings', () => {
  const unwarn = handlerSource('unwarn')
  const lookup = idx(unwarn, 'getWarn.get(')
  assert.match(unwarn.slice(lookup, lookup + 200), /user_id === interaction\.user\.id/)
  assert.ok(lookup < idx(unwarn, 'deleteWarn.get('), 'the check runs before the warning is removed')

  const clear = handlerSource('clearwarnings')
  const self = idx(clear, 'target.id === interaction.user.id')
  assert.ok(self < idx(clear, 'clearWarns.run('))
})
