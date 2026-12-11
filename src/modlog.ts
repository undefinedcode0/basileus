import { ChannelType, Colors, EmbedBuilder, PermissionsBitField, type Guild, type TextChannel } from 'discord.js'
import { client } from './client.js'
import { LogChannelCache } from './logchannelcache.js'
import { store } from './store.js'
import { resolveLogChannelId, type LogCategory } from './logging.js'
import { clip } from './util.js'

const { getLogOverrides, getGuildSettings } = store

const logChannelCache = new LogChannelCache<TextChannel>()

client.on('channelDelete', (channel) => logChannelCache.invalidateChannel(channel.id))

function logChannelIdFor(guildId: string, category: LogCategory): string | null {
  return resolveLogChannelId(category, getLogOverrides(guildId), getGuildSettings(guildId).log_channel_id)
}

export async function getLogChannel(guildId: string, category: LogCategory = 'moderation'): Promise<TextChannel | null> {
  const key = `${guildId}:${category}`
  const cached = logChannelCache.get(key)
  if (cached !== undefined) return cached

  const channelId = logChannelIdFor(guildId, category)
  if (!channelId) {
    logChannelCache.set(key, null)
    return null
  }

  const ch = await client.channels.fetch(channelId).catch(() => null)
  const resolved = ch && ch.type === ChannelType.GuildText ? (ch as TextChannel) : null
  if (!resolved) {
    console.warn(`[warn] ${category} log channel for guild ${guildId} not found or not a text channel.`)
    logChannelCache.markMissing(key)
    return null
  }
  logChannelCache.set(key, resolved)
  return resolved
}

export function invalidateLogChannelCache(guildId: string) {
  logChannelCache.invalidateGuild(guildId)
}

export function logChannelProblem(guild: Guild, channelId: string): string | null {
  const channel = guild.channels.cache.get(channelId)
  if (!channel || channel.type !== ChannelType.GuildText) return 'That has to be a text channel in this server.'
  const me = guild.members.me
  const perms = me ? channel.permissionsFor(me) : null
  const needed = [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages, PermissionsBitField.Flags.EmbedLinks]
  if (!perms?.has(needed)) return 'I need View Channel, Send Messages and Embed Links in that channel first.'
  return null
}

export const logTimeField = () => ({ name: '\u200b', value: `-# <t:${Math.floor(Date.now() / 1000)}:f>`, inline: false })

export async function logModAction(
  guildId: string,
  title: string,
  fields: { name: string; value: string; inline?: boolean }[],
  color: number = Colors.Orange,
  category: LogCategory = 'moderation',
) {
  const ch = await getLogChannel(guildId, category)
  if (!ch) return
  const e = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .addFields([
      ...fields.map((f) => ({ name: f.name, value: clip(f.value || 'none'), inline: f.inline ?? false })),
      logTimeField(),
    ])
  await ch.send({ embeds: [e] }).catch((err) => {
    logChannelCache.invalidateChannel(ch.id)
    console.warn(`[modlog] could not send to log channel ${ch.id} in guild ${guildId}: ${err instanceof Error ? err.message : err}`)
  })
}
