import { PermissionsBitField, type Guild, type Role } from 'discord.js'
import { roleBlockReason } from './reactionroles.js'

export function reactionRoleBlockReason(guild: Guild, role: Role): string | null {
  const me = guild.members.me
  if (!me?.permissions.has(PermissionsBitField.Flags.ManageRoles)) return 'I need the **Manage Roles** permission.'
  return roleBlockReason(
    { id: role.id, managed: role.managed, permissions: role.permissions.bitfield, position: role.position },
    guild.id,
    me.roles.highest.position,
  )
}

export async function fetchReactionTarget(guild: Guild, ref: { channelId: string; messageId: string }) {
  const channel = await guild.channels.fetch(ref.channelId).catch(() => null)
  if (!channel || !channel.isTextBased()) return null
  const message = await channel.messages.fetch(ref.messageId).catch(() => null)
  return message ? { channel, message } : null
}
