import { ChannelType, PermissionsBitField } from 'discord.js'

const F = PermissionsBitField.Flags

export type PermissionMap = Partial<Record<keyof typeof PermissionsBitField.Flags, boolean | null>>

const TEXT_LOCKDOWN_DENY =
  F.SendMessages |
  F.AddReactions |
  F.CreatePublicThreads |
  F.CreatePrivateThreads |
  F.SendMessagesInThreads

const VOICE_LOCKDOWN_DENY = F.Connect | F.Speak

export function lockdownBitsFor(type: ChannelType): bigint | null {
  if (type === ChannelType.GuildText || type === ChannelType.GuildAnnouncement) return TEXT_LOCKDOWN_DENY
  if (type === ChannelType.GuildVoice || type === ChannelType.GuildStageVoice) return VOICE_LOCKDOWN_DENY
  return null
}

const flagNames = Object.keys(F) as Array<keyof typeof F>

export function bitsToPermissionMap(bits: bigint, value: boolean | null): PermissionMap {
  const out: PermissionMap = {}
  for (const name of flagNames) {
    const bit = F[name] as unknown
    if (typeof bit !== 'bigint') continue
    if ((bits & bit) !== 0n) out[name] = value
  }
  return out
}

// only the bits the lockdown touched, and a bit that was neutral before the lock goes back to neutral (null), not left denied
export function lockdownRestoreMap(lockBits: bigint, allow: bigint, deny: bigint): PermissionMap {
  const out: PermissionMap = {}
  for (const name of flagNames) {
    const bit = F[name] as unknown
    if (typeof bit !== 'bigint' || (lockBits & bit) === 0n) continue
    out[name] = (allow & bit) !== 0n ? true : (deny & bit) !== 0n ? false : null
  }
  return out
}
