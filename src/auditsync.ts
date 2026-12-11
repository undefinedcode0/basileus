import { AuditLogEvent } from 'discord.js'
import { client } from './client.js'
import { type AuditEntryLike, AuditMatcher, recordExternalEntry } from './modsync.js'
import { logThrottled } from './scamscan.js'
import { store } from './store.js'

const { cancelScheduledActions, createModCase, hasAuditEntry } = store

// bans and kicks made outside this bot (native moderation, other bots, server settings)
// are recorded as cases from the audit log. the bot's own actions are skipped, since
// /ban and /kick write their own case
const auditMatcher = new AuditMatcher({
  fetchEntries: async (guildId, action) => {
    const guild = client.guilds.cache.get(guildId)
    if (!guild) return []
    const logs = await guild.fetchAuditLogs({
      type: action === 'ban' ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberKick,
      limit: 25,
    })
    return [...logs.entries.values()] as unknown as AuditEntryLike[]
  },
  onMatch: (guildId, action, entry) => {
    // a ban placed by someone else supersedes a pending tempban expiry, otherwise the old timer would lift it
    if (action === 'ban' && entry.targetId && entry.executorId !== client.user?.id) {
      cancelScheduledActions(guildId, entry.targetId, 'unban')
    }
    recordExternalEntry({ hasAuditEntry, createModCase }, client.user?.id, guildId, action, entry)
  },
  onError: (err) => logThrottled('modsync', `[modsync] could not read the audit log: ${err instanceof Error ? err.message : err}`),
})

client.on('guildBanAdd', (ban) => auditMatcher.add(ban.guild.id, 'ban', ban.user.id))
client.on('guildMemberRemove', (member) => auditMatcher.add(member.guild.id, 'kick', member.id))
