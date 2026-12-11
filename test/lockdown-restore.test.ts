import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ChannelType, PermissionOverwrites, PermissionsBitField } from 'discord.js'
import { bitsToPermissionMap, lockdownBitsFor, lockdownRestoreMap } from '../src/lockdownperms.js'

const F = PermissionsBitField.Flags
type Bits = { allow: bigint; deny: bigint }

// applies an edit map the way discord.js does when it edits an overwrite
function apply(current: Bits, map: object): Bits {
  const r = PermissionOverwrites.resolveOverwriteOptions(map as any, current)
  return { allow: r.allow.bitfield, deny: r.deny.bitfield }
}

function lockThenRestore(before: Bits, type: ChannelType = ChannelType.GuildText): Bits {
  const lockBits = lockdownBitsFor(type)!
  const locked = apply(before, bitsToPermissionMap(lockBits, false))
  return apply(locked, lockdownRestoreMap(lockBits, before.allow, before.deny))
}

test('lockdown bits depend on the channel type and categories are skipped', () => {
  assert.equal(lockdownBitsFor(ChannelType.GuildText), lockdownBitsFor(ChannelType.GuildAnnouncement))
  assert.equal(lockdownBitsFor(ChannelType.GuildVoice), lockdownBitsFor(ChannelType.GuildStageVoice))
  assert.ok((lockdownBitsFor(ChannelType.GuildText)! & F.SendMessages) !== 0n)
  assert.ok((lockdownBitsFor(ChannelType.GuildVoice)! & F.Connect) !== 0n)
  assert.equal(lockdownBitsFor(ChannelType.GuildCategory), null)
})

test('unlocking a channel that had no overwrite on @everyone leaves it with no lockdown bits denied', () => {
  const lockBits = lockdownBitsFor(ChannelType.GuildText)!
  const locked = apply({ allow: 0n, deny: 0n }, bitsToPermissionMap(lockBits, false))
  assert.equal(locked.deny, lockBits)
  const after = lockThenRestore({ allow: 0n, deny: 0n })
  assert.deepEqual(after, { allow: 0n, deny: 0n })
})

test('bits that were explicitly allowed or denied before the lock come back as they were', () => {
  const before = { allow: F.SendMessages, deny: F.AddReactions }
  const after = lockThenRestore(before)
  assert.deepEqual(after, before)
})

test('a mix of allowed, denied and neutral lockdown bits is restored bit for bit', () => {
  const before = { allow: F.SendMessages | F.CreatePublicThreads, deny: F.AddReactions | F.SendMessagesInThreads }
  const after = lockThenRestore(before)
  assert.deepEqual(after, before)
  assert.equal(after.deny & F.CreatePrivateThreads, 0n)
})

test('bits outside the lockdown set are never touched by the restore', () => {
  const before = { allow: F.EmbedLinks, deny: F.AttachFiles }
  const lockBits = lockdownBitsFor(ChannelType.GuildText)!
  const locked = apply(before, bitsToPermissionMap(lockBits, false))
  const changedMeanwhile = apply(locked, { ViewChannel: false })
  const after = apply(changedMeanwhile, lockdownRestoreMap(lockBits, before.allow, before.deny))
  assert.ok((after.deny & F.ViewChannel) !== 0n)
  assert.ok((after.allow & F.EmbedLinks) !== 0n)
  assert.ok((after.deny & F.AttachFiles) !== 0n)
  assert.equal(after.deny & lockBits, 0n)
})

test('voice channels restore connect and speak the same way', () => {
  assert.deepEqual(lockThenRestore({ allow: 0n, deny: 0n }, ChannelType.GuildVoice), { allow: 0n, deny: 0n })
  assert.deepEqual(
    lockThenRestore({ allow: F.Speak, deny: 0n }, ChannelType.GuildVoice),
    { allow: F.Speak, deny: 0n },
  )
})

test('the restore map clears neutral bits with null instead of leaving them out', () => {
  const lockBits = lockdownBitsFor(ChannelType.GuildText)!
  const map = lockdownRestoreMap(lockBits, 0n, 0n)
  assert.equal(map.SendMessages, null)
  assert.equal(Object.keys(map).length, Object.keys(bitsToPermissionMap(lockBits, false)).length)
})
