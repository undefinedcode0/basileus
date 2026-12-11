import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PermissionFlagsBits } from 'discord.js'
import {
  dangerousPermissions,
  emojiKey,
  parseEmojiInput,
  parseMessageLink,
  roleBlockReason,
  siblingMappings,
} from '../src/reactionroles.js'

const GUILD = '100000000000000001'
const P = PermissionFlagsBits

test('a message link yields its guild, channel and message, and anything else is refused', () => {
  const ids = ['100000000000000001', '200000000000000002', '300000000000000003']
  const link = `https://discord.com/channels/${ids.join('/')}`
  const expected = { guildId: ids[0], channelId: ids[1], messageId: ids[2] }
  assert.deepEqual(parseMessageLink(link), expected)
  assert.deepEqual(parseMessageLink(`  ${link}/  `), expected)
  assert.deepEqual(parseMessageLink(`https://ptb.discord.com/channels/${ids.join('/')}`), expected)
  assert.equal(parseMessageLink(`https://discord.com/channels/@me/${ids[1]}/${ids[2]}`), null)
  assert.equal(parseMessageLink(`https://example.com/channels/${ids.join('/')}`), null)
  assert.equal(parseMessageLink(ids[2]), null)
})

test('unicode emoji of every shape are accepted and plain text is not', () => {
  for (const e of ['👍', '❤️', '❤', '🇺🇸', '1️⃣', '#️⃣', '👨‍👩‍👧', '👍🏽', '⭐']) {
    assert.ok(parseEmojiInput(e), e)
  }
  for (const e of ['', 'a', '5', ':smile:', 'smile', '👍 👍', '👍a', '<:x:1>']) {
    assert.equal(parseEmojiInput(e), null, JSON.stringify(e))
  }
})

test('a custom emoji is keyed by its id, animated ones too', () => {
  assert.deepEqual(parseEmojiInput('<:party:123456789012345678>'), { key: '123456789012345678', react: '<:party:123456789012345678>', custom: true })
  assert.equal(parseEmojiInput('<a:spin:123456789012345678>')?.key, '123456789012345678')
  assert.equal(parseEmojiInput('<:party:123>'), null)
})

test('a heart typed with or without its variation selector is the same emoji as the reaction reports', () => {
  assert.equal(parseEmojiInput('❤')?.key, parseEmojiInput('❤️')?.key)
  assert.equal(emojiKey({ id: null, name: '❤️' }), parseEmojiInput('❤')?.key)
  assert.equal(emojiKey({ id: '123456789012345678', name: 'party' }), '123456789012345678')
  assert.equal(emojiKey({ id: null, name: null }), null)
})

test('powerful permissions are named, and ordinary ones are not', () => {
  assert.deepEqual(dangerousPermissions(0n), [])
  assert.deepEqual(dangerousPermissions(P.SendMessages | P.ViewChannel | P.Connect), [])
  assert.deepEqual(dangerousPermissions(P.BanMembers | P.ManageRoles | P.SendMessages), ['Manage Roles', 'Ban Members'])
  assert.ok(dangerousPermissions(P.Administrator).includes('Administrator'))
  for (const bit of [P.ManageGuild, P.ManageChannels, P.ManageMessages, P.KickMembers, P.ModerateMembers, P.MentionEveryone, P.ViewAuditLog]) {
    assert.equal(dangerousPermissions(bit).length, 1)
  }
})

const role = (over: Partial<{ id: string; managed: boolean; permissions: bigint; position: number }> = {}) => ({
  id: '500000000000000005',
  managed: false,
  permissions: P.SendMessages,
  position: 3,
  ...over,
})

test('an ordinary role below the bot can be handed out', () => {
  assert.equal(roleBlockReason(role(), GUILD, 10), null)
})

test('@everyone, managed roles, roles at or above the bot and powerful roles are refused, each with its own reason', () => {
  assert.match(roleBlockReason(role({ id: GUILD }), GUILD, 10)!, /@everyone/)
  assert.match(roleBlockReason(role({ managed: true }), GUILD, 10)!, /managed/)
  assert.match(roleBlockReason(role({ position: 10 }), GUILD, 10)!, /above my highest role/)
  assert.match(roleBlockReason(role({ position: 11 }), GUILD, 10)!, /above my highest role/)
  assert.match(roleBlockReason(role(), GUILD, null)!, /above my highest role/)
  assert.match(roleBlockReason(role({ permissions: P.Administrator }), GUILD, 10)!, /Administrator/)
  assert.match(roleBlockReason(role({ permissions: P.KickMembers | P.ManageNicknames }), GUILD, 10)!, /Manage Nicknames, Kick Members/)
})

test('an exclusive pick leaves out its own emoji and any other emoji that gives the same role', () => {
  const rows = [
    { emoji_key: 'a', role_id: 'r1' },
    { emoji_key: 'b', role_id: 'r2' },
    { emoji_key: 'c', role_id: 'r3' },
    { emoji_key: 'd', role_id: 'r1' },
  ]
  assert.deepEqual(siblingMappings(rows, 'a', 'r1').map((r) => r.emoji_key), ['b', 'c'])
  assert.deepEqual(siblingMappings([], 'a', 'r1'), [])
})
