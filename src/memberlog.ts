import {
  AuditLogEvent,
  Colors,
  EmbedBuilder,
  type Guild,
  type GuildMember,
  type PartialGuildMember,
  type TextChannel,
  type User,
} from 'discord.js'
import { client } from './client.js'
import { store } from './store.js'
import { getLogChannel } from './modlog.js'
import { clip } from './util.js'

const { getLogOverrides } = store

// ---------------------------------------------------------------------------
// Member logging: joins, leaves and role changes
// ---------------------------------------------------------------------------

// opt-in: nothing is logged until the members category has its own channel, so a server that
// only set a default log channel is not suddenly flooded with every join and leave
async function getMemberLogChannel(guildId: string): Promise<TextChannel | null> {
  if (!getLogOverrides(guildId).members) return null
  return getLogChannel(guildId, 'members')
}

const memberLogStamp = (userId: string) => ({
  name: '\u200b',
  value: `-# ID: ${userId}\n-# <t:${Math.floor(Date.now() / 1000)}:f>`,
  inline: false,
})

async function sendMemberLog(
  guildId: string,
  user: User,
  title: string,
  color: number,
  fields: { name: string; value: string; inline?: boolean }[],
) {
  const ch = await getMemberLogChannel(guildId)
  if (!ch) return
  const e = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setDescription(`<@${user.id}> ${user.username}`)
    .setThumbnail(user.displayAvatarURL())
    .addFields([
      ...fields.map((f) => ({ name: f.name, value: clip(f.value || 'none'), inline: f.inline ?? false })),
      memberLogStamp(user.id),
    ])
  await ch.send({ embeds: [e] }).catch(() => {})
}

async function logMemberJoin(member: GuildMember) {
  const created = Math.floor(member.user.createdTimestamp / 1000)
  await sendMemberLog(member.guild.id, member.user, 'Member Joined', Colors.Green, [
    { name: 'Account created', value: `<t:${created}:F> (<t:${created}:R>)` },
    { name: 'Members', value: `${member.guild.memberCount}`, inline: true },
    ...(member.user.bot ? [{ name: 'Bot', value: 'yes', inline: true }] : []),
  ])
}

async function logMemberLeave(member: GuildMember | PartialGuildMember) {
  if (member.id === client.user?.id) return
  const joined = member.joinedTimestamp ? Math.floor(member.joinedTimestamp / 1000) : null
  const roles = member.roles.cache
    .filter((r) => r.id !== member.guild.id)
    .sort((a, b) => b.position - a.position)
    .map((r) => `<@&${r.id}>`)
  await sendMemberLog(member.guild.id, member.user, 'Member Left', Colors.Orange, [
    { name: 'Joined', value: joined ? `<t:${joined}:F> (<t:${joined}:R>)` : 'unknown' },
    { name: `Roles (${roles.length})`, value: roles.length ? roles.join(' ') : 'none' },
    { name: 'Members', value: `${member.guild.memberCount}`, inline: true },
  ])
}

// the audit log entry lands a moment after the gateway event, so wait briefly and match on the
// member and the roles involved rather than just taking the newest entry
async function findRoleChangeActor(guild: Guild, userId: string, roleIds: string[]): Promise<string | null> {
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 10 })
    const entry = logs.entries.find(
      (e) =>
        e.targetId === userId &&
        Date.now() - e.createdTimestamp < 15_000 &&
        e.changes.some(
          (c) =>
            (c.key === '$add' || c.key === '$remove') &&
            (c.new as Array<{ id: string }> | undefined)?.some((r) => roleIds.includes(r.id)),
        ),
    )
    return entry?.executorId ?? null
  } catch {
    return null
  }
}

async function logRoleChange(member: GuildMember, added: string[], removed: string[]) {
  if (!(await getMemberLogChannel(member.guild.id))) return
  const actorId = await findRoleChangeActor(member.guild, member.id, [...added, ...removed])
  const list = (ids: string[]) => ids.map((id) => `<@&${id}>`).join(' ')
  await sendMemberLog(member.guild.id, member.user, 'Member Roles Updated', Colors.Blue, [
    ...(added.length ? [{ name: 'Added', value: list(added), inline: true }] : []),
    ...(removed.length ? [{ name: 'Removed', value: list(removed), inline: true }] : []),
    { name: 'Changed by', value: actorId ? `<@${actorId}>` : 'unknown' },
  ])
}

client.on('guildMemberAdd', (member) => {
  logMemberJoin(member).catch((err) => console.error('[member log] join failed:', err))
})

client.on('guildMemberRemove', (member) => {
  logMemberLeave(member).catch((err) => console.error('[member log] leave failed:', err))
})

// a member that was not cached has no "before" to compare against, so it is skipped
client.on('guildMemberUpdate', (oldMember, newMember) => {
  if (oldMember.partial) return
  const added = [...newMember.roles.cache.keys()].filter((id) => !oldMember.roles.cache.has(id))
  const removed = [...oldMember.roles.cache.keys()].filter((id) => !newMember.roles.cache.has(id))
  if (!added.length && !removed.length) return
  logRoleChange(newMember, added, removed).catch((err) => console.error('[member log] role change failed:', err))
})
