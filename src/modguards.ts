import { Colors, Team, type Guild, type GuildMember } from 'discord.js'
import { ActionLimiter, MOD_ACTION_WINDOW_MS } from './actionlimit.js'
import { client } from './client.js'
import { logModAction } from './modlog.js'
import { store } from './store.js'
import { formatDuration } from './util.js'

const { getGuildSettings } = store

export function hierarchyError(actor: GuildMember, target: GuildMember): string | null {
  const guild = target.guild
  if (target.id === guild.ownerId) return 'You cannot moderate the server owner.'
  if (target.id === actor.id) return 'You cannot do that to yourself.'
  if (actor.id !== guild.ownerId && actor.roles.highest.position <= target.roles.highest.position) {
    return 'That user has a role equal to or higher than yours.'
  }
  return null
}

let ownerIds: Set<string> | null = null

export async function isBotOwner(userId: string): Promise<boolean> {
  if (!ownerIds) {
    const app = await client.application?.fetch().catch(() => null)
    const owner = app?.owner
    if (!owner) return false
    ownerIds = owner instanceof Team ? new Set([owner.ownerId ?? '', ...owner.members.keys()]) : new Set([owner.id])
  }
  return ownerIds.has(userId)
}

export const modActionLimiter = new ActionLimiter()

export async function modActionLimitError(
  guild: Guild,
  actor: GuildMember,
  action: 'ban' | 'kick',
  targetId: string,
): Promise<string | null> {
  const limit = getGuildSettings(guild.id).mod_action_limit
  if (limit <= 0 || actor.id === guild.ownerId) return null

  const now = Date.now()
  const key = `${guild.id}:${actor.id}`
  const result = modActionLimiter.tryAcquire(key, limit, now)
  if (result.ok) return null

  if (modActionLimiter.shouldAlert(key, now)) {
    await logModAction(guild.id, 'Mod Action Limit Reached', [
      { name: 'Moderator', value: `${actor.user.username} (${actor.id})` },
      { name: 'Blocked', value: `${action} of <@${targetId}>`, inline: true },
      { name: 'Used', value: `${result.used} of ${limit} in ${formatDuration(MOD_ACTION_WINDOW_MS)}`, inline: true },
    ], Colors.Red)
  }
  return `You have already made ${result.used} of the ${limit} bans and kicks allowed in ${formatDuration(MOD_ACTION_WINDOW_MS)}. Try again in ${formatDuration(result.retryAfterMs)}, or ask the server owner.`
}
