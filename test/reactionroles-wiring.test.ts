import { test } from 'node:test'
import assert from 'node:assert/strict'

import { botSource, handlerSource } from './helpers/source.js'
const source = botSource

const after = (needle: string, length: number) => {
  const at = source.indexOf(needle)
  assert.ok(at >= 0, `missing: ${needle}`)
  return source.slice(at, at + length)
}

test('the client asks for reaction events and can see reactions on messages it has not cached', () => {
  const client = after('const client = new Client(', 700)
  assert.ok(client.includes('GatewayIntentBits.GuildMessageReactions'))
  assert.ok(client.includes('Partials.Reaction'))
  assert.ok(client.includes('Partials.User'))
})

test('reacting looks the mapping up first, skips bots, and gives or takes the role', () => {
  const block = after('async function applyReactionRole(', 2600)
  assert.ok(block.indexOf('user.bot') < block.indexOf('getReactionRole.get('), 'bots are ignored before any lookup')
  assert.ok(block.indexOf('getReactionRole.get(') < block.indexOf('guild.members.fetch('), 'no member is fetched for an unrelated reaction')
  assert.ok(block.includes("member.roles.add(role, 'Reaction role')"))
  assert.ok(block.includes("member.roles.remove(role, 'Reaction role removed')"))
})

test('a role is checked again when it is handed out, so a role that became powerful later is not given', () => {
  const block = after('async function applyReactionRole(', 2600)
  const check = block.indexOf('reactionRoleBlockReason(guild, role)')
  assert.ok(check > 0)
  assert.ok(check < block.indexOf('member.roles.add('), 'the check comes before the role is added')
})

test('the block reason covers Manage Roles and hands the real facts of the role to the pure check', () => {
  const block = after('function reactionRoleBlockReason(', 700)
  assert.ok(block.includes('ManageRoles'))
  assert.ok(block.includes('roleBlockReason('))
  assert.ok(block.includes('me.roles.highest.position'))
})

test('removing and deleting clean up: messages, bulk deletes and roles drop their mappings', () => {
  assert.ok(after("client.on('messageDelete', (msg) => {\n  deleteReactionRolesForMessage", 200).includes('msg.id'))
  assert.ok(after("client.on('messageDeleteBulk'", 200).includes('deleteReactionRolesForMessage.run(id)'))
  assert.ok(after("client.on('roleDelete'", 200).includes('deleteReactionRolesForRole.run(role.guild.id, role.id)'))
})

test('/reactionrole needs Manage Roles in the handler and refuses roles the invoker could not hand out themselves', () => {
  const block = handlerSource('reactionrole')
  assert.ok(block.includes('PermissionsBitField.Flags.ManageRoles'))
  assert.ok(block.includes('reactionRoleBlockReason(guild, role)'))
  assert.ok(block.includes('invoker.roles.highest.comparePositionTo(role) <= 0'))
  assert.ok(block.includes('guild.ownerId !== invoker.id'), 'the owner is the one exception')
})

test('/reactionrole add reacts before it saves, so a rejected emoji is never stored', () => {
  const block = handlerSource('reactionrole')
  const react = block.indexOf('target.message.react(')
  const save = block.indexOf('upsertReactionRole.run(')
  assert.ok(react > 0 && save > react)
})

test('/reactionrole only takes links to messages in this server and caps how many it stores', () => {
  const block = handlerSource('reactionrole')
  assert.ok(block.includes('ref.guildId !== guild.id'))
  assert.ok(block.includes('MAX_REACTION_ROLES_PER_MESSAGE'))
  assert.ok(block.includes('MAX_REACTION_ROLES_PER_GUILD'))
})

test('/case importfile needs Manage Server, refuses big files, and can run as a dry run that writes nothing', () => {
  const block = after("if (sub === 'importfile')", 7000)
  assert.ok(block.includes('PermissionsBitField.Flags.ManageGuild'))
  assert.ok(block.includes('parseTimeZone(zoneInput)'), 'the time zone is validated before the file is read')
  assert.ok(block.includes('parseDynoLog(await res.text(), zone)'), 'and handed to the parser')
  assert.ok(block.includes('file.size > 1_000_000'))
  const dry = block.indexOf('if (!dryRun) importDynoData(')
  assert.ok(dry > 0, 'the write is skipped on a dry run')
  assert.ok(block.indexOf('planDynoImport(') < dry, 'it plans first and writes after')
})
