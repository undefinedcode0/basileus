import { ChannelType, PermissionsBitField, type TextChannel } from 'discord.js'
import { listCases } from './casesview.js'
import { client } from './client.js'
import { createDashboardServer, MIN_SECRET_LENGTH, type LogKey } from './dashboardapi.js'
import { LOG_CATEGORIES, resolveLogChannelId } from './logging.js'
import { invalidateLogChannelCache, logChannelProblem, logModAction } from './modlog.js'
import { store } from './store.js'
import { requestAction } from './modactions.js'
import { createAccessList, MAX_LISTED, type AccessEdit } from './accesslist.js'
import { createTranscriptViews } from './transcriptsview.js'
import { createWordOps, type WordEdit } from './wordops.js'
import { invalidateWordFilterCache } from './wordfiltercache.js'

const words = createWordOps(store)
const transcripts = createTranscriptViews(store)
const access = createAccessList(store)

function getTranscripts(guildId: string, userId: string, query: Parameters<typeof transcripts.view>[1]) {
  if (query.id !== null || query.log) console.log(`[dashboard] ${query.log ? 'edit log' : `transcript ${query.id}`} viewed: guild ${guildId} by ${userId}`)
  return transcripts.view(guildId, query, async (channelId) => {
    const guild = client.guilds.cache.get(guildId)
    const member = await guild?.members.fetch(userId).catch(() => null)
    if (!guild || !member) return false
    const channel = await guild.channels.fetch(channelId).catch(() => null)
    return channel
      ? channel.permissionsFor(member).has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageMessages])
      : member.permissions.has(PermissionsBitField.Flags.ManageGuild)
  })
}

async function setTranscripts(guildId: string, userId: string, username: string, on: boolean) {
  if (!transcripts.setEnabled(guildId, on)) return
  await logModAction(guildId, 'Dashboard Transcript Viewing Changed', [
    { name: 'Viewing', value: on ? 'enabled' : 'disabled' },
    { name: 'Moderator', value: `${username} (${userId})`, inline: true },
  ]).catch((err) => console.error('[dashboard] mod log failed:', err))
}

async function editWords(guildId: string, userId: string, username: string, change: WordEdit) {
  const result = await words.edit(guildId, userId, change)
  if ('summary' in result) {
    invalidateWordFilterCache(guildId)
    await logModAction(guildId, 'Dashboard Word Filter Changed', [
      { name: 'Change', value: result.summary },
      { name: 'Moderator', value: `${username} (${userId})`, inline: true },
    ]).catch((err) => console.error('[dashboard] mod log failed:', err))
  }
  return result
}

async function editAccess(guildId: string, userId: string, username: string, edit: AccessEdit): Promise<{ summary: string } | { problem: string }> {
  let summary: string
  if ('add' in edit) {
    const member = await client.guilds.cache.get(guildId)?.members.fetch(edit.add).catch(() => null)
    if (!member) return { problem: 'that user is not in this server' }
    if (member.user.bot) return { problem: 'bots cannot be added' }
    const result = access.add(guildId, member.id, member.user.username, userId)
    if (result === 'exists') return { problem: 'that person is already on the list' }
    if (result === 'full') return { problem: `the list is limited to ${MAX_LISTED} people` }
    summary = `added ${member.user.username} (${member.id})`
  } else {
    if (!access.remove(guildId, edit.remove)) return { problem: 'that person is not on the list' }
    summary = `removed ${edit.remove}`
  }
  await logModAction(guildId, 'Dashboard Access List Changed', [
    { name: 'Change', value: summary },
    { name: 'Moderator', value: `${username} (${userId})`, inline: true },
  ]).catch((err) => console.error('[dashboard] mod log failed:', err))
  return { summary }
}

function currentLogs(guildId: string) {
  const overrides = store.getLogOverrides(guildId)
  const own = Object.fromEntries(LOG_CATEGORIES.map((c) => [c, overrides[c] ?? null]))
  return { default: store.getGuildSettings(guildId).log_channel_id, ...own } as Record<LogKey, string | null>
}

async function visibleChannels(guildId: string, userId: string) {
  const guild = client.guilds.cache.get(guildId)
  const member = await guild?.members.fetch(userId).catch(() => null)
  if (!guild || !member) return []
  return [...guild.channels.cache.values()]
    .filter((c): c is TextChannel => c.type === ChannelType.GuildText && !!c.permissionsFor(member)?.has(PermissionsBitField.Flags.ViewChannel))
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((c) => ({ id: c.id, name: c.name }))
}

async function setLog(guildId: string, userId: string, username: string, key: LogKey, channelId: string | null) {
  const guild = client.guilds.cache.get(guildId)
  if (!guild) return 'server not found'
  if (channelId) {
    if (!(await visibleChannels(guildId, userId)).some((c) => c.id === channelId)) return 'you cannot see that channel'
    const problem = logChannelProblem(guild, channelId)
    if (problem) return problem
  }
  const before = currentLogs(guildId)
  if (before[key] === channelId) return null
  const oldId = key === 'default' ? before.default : resolveLogChannelId(key, store.getLogOverrides(guildId), before.default)

  if (key === 'default') store.updateGuildSettings(guildId, { log_channel_id: channelId })
  else if (channelId) store.setLogOverride(guildId, key, channelId)
  else store.clearLogOverride(guildId, key)
  invalidateLogChannelCache(guildId)

  const text = `${key} logs: ${channelId ? `<#${channelId}>` : 'no channel of their own'} (changed from the dashboard by ${username}, ${userId})`
  const old = oldId ? guild.channels.cache.get(oldId) : null
  if (old?.type === ChannelType.GuildText) {
    await old.send({ content: text, allowedMentions: { parse: [] } }).catch((err) => console.warn('[dashboard] old channel notice failed:', err.message))
  }
  await logModAction(guildId, 'Dashboard Log Channel Changed', [{ name: 'Change', value: text }])
  return null
}

export function startDashboard() {
  const secret = (process.env.DASHBOARD_SECRET ?? '').trim()
  if (!secret) return
  if (secret.length < MIN_SECRET_LENGTH) {
    console.warn(`[dashboard] DASHBOARD_SECRET is under ${MIN_SECRET_LENGTH} characters, dashboard api is off`)
    return
  }
  const port = Number(process.env.DASHBOARD_PORT ?? 8788)

  const server = createDashboardServer({
    secret,
    setLog,
    requestAction,
    getTranscripts,
    setTranscripts,
    getWords: words.list,
    getCases: (guildId, userId, query) => {
      console.log(`[dashboard] cases viewed: guild ${guildId} by ${userId}`)
      return listCases(store, guildId, query)
    },
    editWords,
    getLogs: async (guildId, userId) => ({ channels: await visibleChannels(guildId, userId), logs: currentLogs(guildId) }),
    async manager(guildId, userId) {
      const guild = client.guilds.cache.get(guildId)
      if (!guild) return null
      const member = await guild.members.fetch(userId).catch(() => null)
      if (!member) return null
      const role = member.permissions.has(PermissionsBitField.Flags.ManageGuild) ? 'manager' : access.has(guildId, userId) ? 'listed' : null
      if (!role) return null
      return { guild: { id: guild.id, name: guild.name, icon: guild.icon }, username: member.user.username, role }
    },
    listedGuilds: access.guildsFor,
    getAccess: access.list,
    editAccess,
    getSettings: store.getGuildSettings,
    updateSettings: store.updateGuildSettings,
    logChange: (guildId, userId, username, changes) =>
      logModAction(guildId, 'Dashboard Settings Changed', [
        { name: 'Changes', value: changes.map((c) => `${c.name}: ${c.from} to ${c.to}`).join('\n') },
        { name: 'Moderator', value: `${username} (${userId})`, inline: true },
      ]),
  })

  server.on('error', (err) => console.error('[dashboard] server error:', err.message))
  server.listen(port, '127.0.0.1', () => console.log(`[dashboard] listening on 127.0.0.1:${port}`))
}
