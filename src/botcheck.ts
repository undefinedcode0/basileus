import { PermissionsBitField, type Guild, type GuildMember } from 'discord.js'

const NEEDED = {
  ban: { flag: PermissionsBitField.Flags.BanMembers, label: 'Ban Members' },
  kick: { flag: PermissionsBitField.Flags.KickMembers, label: 'Kick Members' },
} as const

// checked before anything is sent to the target, so a ban or kick that cannot work never reaches their DMs
export async function botActionError(
  guild: Guild,
  target: GuildMember | null,
  action: 'ban' | 'kick',
): Promise<string | null> {
  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null))
  if (me && !me.permissions.has(NEEDED[action].flag)) return `I need the **${NEEDED[action].label}** permission.`
  if (!target) return null
  const able = action === 'ban' ? target.bannable : target.kickable
  return able ? null : `I can't ${action} that member. Their top role is at or above mine, or they own the server.`
}
