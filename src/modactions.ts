import { randomUUID } from 'node:crypto'
import { ActionRowBuilder, ButtonBuilder, type ButtonInteraction, ButtonStyle, ChannelType, type Guild, MessageFlags, PermissionsBitField } from 'discord.js'
import { botActionError } from './botcheck.js'
import { executeBan } from './banexec.js'
import { client } from './client.js'
import { hierarchyError, modActionLimitError, modActionLimiter } from './modguards.js'
import { logChannelProblem, logModAction } from './modlog.js'
import { resolveLogChannelId } from './logging.js'
import { store } from './store.js'
import { formatDuration, MAX_TEMPBAN_MS, MOD_ACTION_DM, parseDuration, parseDurationUpTo } from './util.js'

export type ActionRequest = { action: 'warn' | 'timeout' | 'kick' | 'ban'; targetId: string; reason: string; duration: string | null }

export const DASH_ACTION_PREFIX = 'dashact:'
const TTL_MS = 5 * 60_000
const pending = new Map<string, ActionRequest & { guildId: string; userId: string; expires: number }>()

const NEEDED = {
  warn: PermissionsBitField.Flags.ModerateMembers,
  timeout: PermissionsBitField.Flags.ModerateMembers,
  kick: PermissionsBitField.Flags.KickMembers,
  ban: PermissionsBitField.Flags.BanMembers,
}

async function check(guild: Guild, userId: string, { action, targetId, duration }: ActionRequest) {
  const actor = await guild.members.fetch(userId).catch(() => null)
  if (!actor?.permissions.has(NEEDED[action])) return { problem: 'you do not have permission for that action' }
  const target = await guild.members.fetch(targetId).catch(() => null)
  if (!target && action !== 'ban') return { problem: 'that user is not in this server' }
  const ms =
    action === 'timeout' ? parseDuration(duration ?? '') : action === 'ban' && duration ? parseDurationUpTo(duration, MAX_TEMPBAN_MS) : null
  if (action === 'timeout' && !ms) return { problem: 'use a duration like 10m, 2h or 1d (max 28d)' }
  if (action === 'ban' && duration && !ms) return { problem: 'use a duration like 12h, 3d or 2w (max 365d), or leave it empty for a permanent ban' }
  const problem =
    (target ? hierarchyError(actor, target) : null) ??
    (action === 'kick' || action === 'ban' ? await botActionError(guild, target, action) : null) ??
    (action === 'timeout' && !target?.moderatable ? 'i cannot time out that user' : null)
  return problem ? { problem } : { problem: null, actor, target, ms }
}

export async function requestAction(guildId: string, userId: string, request: ActionRequest): Promise<string | null> {
  const guild = client.guilds.cache.get(guildId)
  if (!guild) return 'server not found'
  const checked = await check(guild, userId, request)
  if (checked.problem !== null) return checked.problem

  const channelId = resolveLogChannelId('moderation', store.getLogOverrides(guildId), store.getGuildSettings(guildId).log_channel_id)
  if (!channelId || logChannelProblem(guild, channelId)) return 'set a moderation log channel i can post in first'
  const channel = guild.channels.cache.get(channelId)
  if (channel?.type !== ChannelType.GuildText || !channel.permissionsFor(checked.actor).has(PermissionsBitField.Flags.ViewChannel)) {
    return 'you need to be able to see the moderation log channel'
  }

  for (const [key, p] of pending) if (p.expires < Date.now()) pending.delete(key)
  const id = randomUUID()
  pending.set(id, { ...request, guildId, userId, expires: Date.now() + TTL_MS })
  const button = new ButtonBuilder().setCustomId(`${DASH_ACTION_PREFIX}${id}`).setLabel(`Confirm ${request.action}`).setStyle(ButtonStyle.Danger)
  const length = checked.ms ? ` for ${formatDuration(checked.ms)}` : ''
  await channel.send({
    content: `<@${userId}> requested from the dashboard: ${request.action} <@${request.targetId}>${length}. reason: ${request.reason}\nexpires in 5 minutes.`,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
    allowedMentions: { users: [userId] },
  })
  return null
}

export async function handleDashActionButton(interaction: ButtonInteraction) {
  const say = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral })
  const id = interaction.customId.slice(DASH_ACTION_PREFIX.length)
  const request = pending.get(id)
  const guild = interaction.guild
  if (!guild || !request || request.guildId !== guild.id || request.expires < Date.now()) return void (await say('that request expired.'))
  if (interaction.user.id !== request.userId) return void (await say('only the person who requested this can confirm it.'))
  pending.delete(id)
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })

  const checked = await check(guild, request.userId, request)
  if (checked.problem !== null) return void (await interaction.editReply(checked.problem))
  const { actor, target, ms } = checked
  const { action, reason } = request

  if (action === 'ban') {
    const user = target?.user ?? (await client.users.fetch(request.targetId).catch(() => null))
    const limit = await modActionLimitError(guild, actor, 'ban', request.targetId)
    if (limit || !user) return void (await interaction.editReply(limit ?? 'that user does not exist'))
    const result = await executeBan({
      guild,
      target: user,
      actorId: actor.id,
      actorTag: actor.user.username,
      reason,
      deleteDays: 0,
      banMs: ms,
      appealWanted: !ms,
    })
    if (result.done) await interaction.message.edit({ components: [] }).catch(() => {})
    return void (await interaction.editReply(result.done ? 'done.' : 'that failed. check the member and the case list before retrying.'))
  }
  if (!target) return void (await interaction.editReply('that user is not in this server'))

  if (action === 'kick') {
    const limit = await modActionLimitError(guild, actor, 'kick', target.id)
    if (limit) return void (await interaction.editReply(limit))
  }

  let title = 'User Warned'
  try {
    if (action === 'warn') {
      store.insertWarn.run({ guild_id: guild.id, user_id: target.id, moderator_id: actor.id, reason, kind: 'manual', created_at_ms: Date.now() })
      await target.send(MOD_ACTION_DM(guild.name, 'warned', reason)).catch(() => {})
    } else if (action === 'timeout') {
      await target.timeout(ms!, reason)
      title = 'User Timed Out'
    } else {
      await target.send(MOD_ACTION_DM(guild.name, 'kicked', reason)).catch(() => {})
      await target.kick(reason)
      const number = store.createModCase({
        guild_id: guild.id,
        action_type: 'kick',
        target_id: target.id,
        target_tag: target.user.username,
        moderator_id: actor.id,
        moderator_tag: actor.user.username,
        reason,
        created_at_ms: Date.now(),
      })
      title = `User Kicked - Case #${number}`
    }
  } catch (err) {
    console.error(`[dashboard] ${action} on ${target.id} in ${guild.id} failed:`, err)
    if (action === 'kick') modActionLimiter.release(`${guild.id}:${actor.id}`)
    return void (await interaction.editReply('that failed. check the member and the case list before retrying.'))
  }

  await interaction.message.edit({ components: [] }).catch(() => {})
  await interaction.editReply('done.')
  await logModAction(guild.id, title, [
    { name: 'User', value: `${target.user.username} (${target.id})` },
    { name: 'Moderator', value: `${actor.user.username} (${actor.id})`, inline: true },
    ...(ms ? [{ name: 'Duration', value: formatDuration(ms), inline: true }] : []),
    { name: 'Reason', value: reason },
  ]).catch((err) => console.error('[dashboard] mod log failed:', err))
}
