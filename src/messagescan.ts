import { Colors, GuildMember, PermissionsBitField, RESTJSONErrorCodes } from 'discord.js'
import { AD_SCORE_MIN, scoreAdText } from './adfilter.js'
import { type AutomodFeature, isChannelExempt } from './automod.js'
import { client } from './client.js'
import { getLinkLists } from './linklists.js'
import { readable } from './forwarded.js'
import { createRequester, createUnwrapper, defangUrl, type NewcomerReason, scanLinks } from './linkscan.js'
import { resolveLogChannelId } from './logging.js'
import { attachmentsToJson, quoteBlock } from './messagehelpers.js'
import { logModAction } from './modlog.js'
import { handlePotentialScam, isSafeForAutoAction } from './scamscan.js'
import { SpamWatch } from './spamwatch.js'
import { clip, extractInviteCodes, formatDuration, WORD_FILTER_WARN_DM } from './util.js'
import { matchingFilters, shouldDm, shouldTimeout, WORD_FILTER_ESCALATION, wordFilterWarnReason } from './wordfilter.js'
import { getCompiledWordFilters } from './wordfiltercache.js'
import { store } from './store.js'

const { insertWarn, countRecentWarnsByKind, getLogOverrides, getAutomodExemptions, getGuildSettings, upsertCachedMessage } = store

// string: the guild the invite points at, null: the invite is gone or has no guild,
// undefined: the lookup itself failed, so there is no basis to call it foreign
export const inviteCache = new Map<string, { guildId: string | null | undefined; expires: number }>()
const MENTION_SPAM_TIMEOUT_MS = 10 * 60_000
const SPAM_TIMEOUT_MS = 60 * 60_000
const spamWatch = new SpamWatch()

export async function inviteGuildId(code: string): Promise<string | null | undefined> {
  const cached = inviteCache.get(code)
  if (cached && cached.expires > Date.now()) return cached.guildId
  let guildId: string | null | undefined
  let ttl = 30_000
  try {
    const invite = await client.fetchInvite(code)
    guildId = invite.guild?.id ?? null
    ttl = 10 * 60_000
  } catch (err) {
    guildId = (err as { code?: number }).code === RESTJSONErrorCodes.UnknownInvite ? null : undefined
  }
  inviteCache.set(code, { guildId, expires: Date.now() + ttl })
  return guildId
}

const unwrapLink = createUnwrapper(createRequester())
const LINK_SCAM_TIMEOUT_MS = 60 * 60_000

// blocked domains (also behind known shorteners) are deleted and the author timed out. brand new
// accounts and members can't post links at all for a while, which is only deleted with a notice
async function handleLinkScam(msg: any, settings: ReturnType<typeof getGuildSettings>): Promise<boolean> {
  if (!settings.link_filter_enabled) return false
  const { content, forwarded } = readable(msg)
  if (!content) return false

  const member: GuildMember | null = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null))
  if (!member || isAutomodExempt(member)) return false
  if (isChannelExempt(getAutomodExemptions(msg.guild.id), 'links', msg.channel.id, msg.channel.parentId)) return false

  const now = Date.now()
  let newcomer: NewcomerReason | null = null
  if (settings.link_new_account_hours > 0 && now - msg.author.createdTimestamp < settings.link_new_account_hours * 3_600_000) {
    newcomer = 'account'
  } else if (settings.link_new_member_minutes > 0 && member.joinedTimestamp && now - member.joinedTimestamp < settings.link_new_member_minutes * 60_000) {
    newcomer = 'member'
  }

  const verdict = await scanLinks({ content, lists: getLinkLists(msg.guild.id), unwrap: unwrapLink, newcomer })
  if (!verdict) return false

  await msg.delete().catch(() => {})
  const user = `${msg.author.username} (${msg.author.id})`
  const excerpt = quoteBlock(content)

  if (verdict.kind === 'blocked') {
    let outcome = forwarded ? 'forwarded message deleted, no action against the user' : 'message deleted'
    if (!forwarded && member.moderatable) {
      const ok = await member
        .timeout(LINK_SCAM_TIMEOUT_MS, 'Automod: blocked scam domain')
        .then(() => true)
        .catch(() => false)
      if (ok) outcome = `message deleted, timed out for ${formatDuration(LINK_SCAM_TIMEOUT_MS)}`
    }
    await logModAction(msg.guild.id, 'Scam Link Removed', [
      { name: 'User', value: user },
      { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
      { name: 'Blocked domain', value: `\`${defangUrl(verdict.domain)}\``, inline: true },
      { name: 'Link', value: `\`${clip(defangUrl(verdict.link), 300)}\`` },
      ...(verdict.via.length
        ? [{ name: 'Redirect chain', value: verdict.via.map((u) => `\`${clip(defangUrl(u), 150)}\``).join('\n') }]
        : []),
      { name: 'Action', value: outcome },
      { name: 'Message', value: excerpt },
    ], Colors.Red, 'automod')
    return true
  }

  const why = verdict.reason === 'account'
    ? `account created ${formatDuration(now - msg.author.createdTimestamp)} ago (limit ${settings.link_new_account_hours}h)`
    : `joined ${formatDuration(now - (member.joinedTimestamp ?? now))} ago (limit ${settings.link_new_member_minutes}m)`
  const notice = await msg.channel
    .send(`<@${msg.author.id}>, new ${verdict.reason === 'account' ? 'accounts' : 'members'} can't post links yet.`)
    .catch(() => null)
  if (notice) setTimeout(() => notice.delete().catch(() => {}), 6000)
  await logModAction(msg.guild.id, 'Newcomer Link Removed', [
    { name: 'User', value: user },
    { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
    { name: 'Why', value: why, inline: true },
    { name: 'Link', value: `\`${clip(defangUrl(verdict.link), 300)}\`` },
  ], Colors.Orange, 'automod')
  return true
}

function isAutomodExempt(member: GuildMember): boolean {
  return (
    member.permissions.has(PermissionsBitField.Flags.ManageMessages) ||
    member.permissions.has(PermissionsBitField.Flags.ManageGuild)
  )
}

async function handleAutomodMessage(msg: any, settings: ReturnType<typeof getGuildSettings>) {
  if (!settings.invite_filter_enabled && !settings.ad_filter_enabled && !settings.mention_limit) return

  const member: GuildMember | null = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null))
  if (!member || isAutomodExempt(member)) return

  const { content } = readable(msg)

  const exemptions = getAutomodExemptions(msg.guild.id)
  const exempt = (feature: AutomodFeature) => isChannelExempt(exemptions, feature, msg.channel.id, msg.channel.parentId)

  if (settings.invite_filter_enabled && content && !exempt('invites')) {
    const codes = extractInviteCodes(content)
    let foreign = false
    for (const code of codes) {
      const owner = await inviteGuildId(code)
      if (owner !== undefined && owner !== msg.guild.id) {
        foreign = true
        break
      }
    }
    if (foreign) {
      await msg.delete().catch(() => {})
      const notice = await msg.channel
        .send(`<@${msg.author.id}>, invite links to other servers aren't allowed here.`)
        .catch(() => null)
      if (notice) setTimeout(() => notice.delete().catch(() => {}), 6000)
      await logModAction(msg.guild.id, 'Invite Link Removed', [
        { name: 'User', value: `${msg.author.username} (${msg.author.id})` },
        { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
        { name: 'Message', value: content },
      ], Colors.Orange, 'automod')
      return
    }
  }

  if (settings.ad_filter_enabled && content && !exempt('ads')) {
    const ad = scoreAdText(content)
    if (ad.score >= AD_SCORE_MIN) {
      await msg.delete().catch(() => {})
      const notice = await msg.channel
        .send(`<@${msg.author.id}>, advertising isn't allowed here.`)
        .catch(() => null)
      if (notice) setTimeout(() => notice.delete().catch(() => {}), 6000)
      await logModAction(msg.guild.id, 'Advertisement Removed', [
        { name: 'User', value: `${msg.author.username} (${msg.author.id})` },
        { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
        { name: 'Matched', value: `${ad.hits.join(', ')} (score ${ad.score})`, inline: true },
        { name: 'Message', value: clip(content, 1000) },
      ], Colors.Orange, 'automod')
      return
    }
  }

  if (settings.mention_limit > 0 && !exempt('mentions')) {
    const count =
      msg.mentions.users.filter((u: any) => !u.bot && u.id !== msg.author.id).size + msg.mentions.roles.size
    if (count >= settings.mention_limit) {
      await msg.delete().catch(() => {})
      let outcome = 'message deleted'
      if (member.moderatable) {
        const ok = await member
          .timeout(MENTION_SPAM_TIMEOUT_MS, 'Automod: mention spam')
          .then(() => true)
          .catch(() => false)
        if (ok) outcome = `message deleted, timed out for ${formatDuration(MENTION_SPAM_TIMEOUT_MS)}`
      }
      await logModAction(msg.guild.id, 'Mention Spam', [
        { name: 'User', value: `${msg.author.username} (${msg.author.id})` },
        { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
        { name: 'Mentions', value: `${count} (limit ${settings.mention_limit})`, inline: true },
        { name: 'Action', value: outcome },
      ], Colors.Orange, 'automod')
    }
  }
}

// only cache for guilds actually using the log channel feature - no point
// persisting content for a server that never reads it back
export function cacheMessage(msg: any, settings: ReturnType<typeof getGuildSettings>) {
  if (!resolveLogChannelId('messages', getLogOverrides(msg.guild.id), settings.log_channel_id)) return
  upsertCachedMessage.run({
    message_id: msg.id,
    guild_id: msg.guild.id,
    channel_id: msg.channel.id,
    author_id: msg.author.id,
    author_tag: msg.author.username,
    content: msg.content ?? '',
    attachments_json: attachmentsToJson(msg),
    created_at_ms: Date.now(),
    // ignored by the INSERT branch (which hardcodes NULL for a brand-new row);
    // only takes effect via the ON CONFLICT branch, i.e. when this message was
    // already cached and is now being re-upserted because it was edited
    edited_at_ms: Date.now(),
  })
}

async function handleWordFilter(msg: any, settings: ReturnType<typeof getGuildSettings>): Promise<boolean> {
  if (!settings.word_filter_enabled) return false
  const { content, forwarded } = readable(msg)
  if (!content.trim()) return false

  const member: GuildMember | null = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null))
  if (member && isAutomodExempt(member)) return false

  const f = matchingFilters(getCompiledWordFilters(msg.guild.id), content)[0]
  if (!f) return false

  await msg.delete().catch(() => {})

  // whoever forwards may be reporting it, so only the message goes
  if (forwarded) {
    await logModAction(msg.guild.id, 'Word Filter Triggered', [
      { name: 'User', value: `${msg.author.username} (${msg.author.id})` },
      { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
      { name: 'Filter', value: `#${f.id} (${f.label})`, inline: true },
      { name: 'Action', value: 'Forwarded message removed, no warning', inline: true },
    ], Colors.Red, 'automod')
    return true
  }

  const now = Date.now()
  const reason = wordFilterWarnReason(f)
  insertWarn.run({
    guild_id: msg.guild.id,
    user_id: msg.author.id,
    moderator_id: client.user?.id ?? 'automod',
    reason,
    kind: 'wordfilter',
    created_at_ms: now,
  })
  const { count: strikes } = countRecentWarnsByKind.get(
    msg.guild.id,
    msg.author.id,
    now - WORD_FILTER_ESCALATION.windowMs,
    'wordfilter',
  ) as { count: number }

  const timedOut =
    shouldTimeout(strikes) && member?.moderatable
      ? await member.timeout(WORD_FILTER_ESCALATION.timeoutMs, reason).then(() => true).catch(() => false)
      : false
  const dmDelivered = shouldDm(strikes, timedOut)
    ? await msg.author
        .send(WORD_FILTER_WARN_DM(msg.guild.name, timedOut ? WORD_FILTER_ESCALATION.timeoutMs : undefined))
        .then(() => true)
        .catch(() => false)
    : false

  // neither the warning nor the log quotes the message or the matched word, so a
  // bad-faith poster can't use them to probe exactly what wording slips past the filter
  await logModAction(msg.guild.id, 'Word Filter Triggered', [
    { name: 'User', value: `${msg.author.username} (${msg.author.id})` },
    { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
    { name: 'Filter', value: `#${f.id} (${f.label})`, inline: true },
    {
      name: 'Action',
      value: timedOut ? `Warned and timed out for ${formatDuration(WORD_FILTER_ESCALATION.timeoutMs)}` : 'Warned',
      inline: true,
    },
    { name: 'Strikes', value: `${strikes} in the last ${formatDuration(WORD_FILTER_ESCALATION.windowMs)}`, inline: true },
    { name: 'DM', value: dmDelivered ? 'Delivered' : 'Not sent or could not deliver', inline: true },
  ], Colors.Red, 'automod')
  return true
}

async function handleSpamWatch(msg: any, settings: ReturnType<typeof getGuildSettings>): Promise<boolean> {
  if (!settings.spam_filter_enabled) return false

  const member: GuildMember | null = msg.member ?? (await msg.guild.members.fetch(msg.author.id).catch(() => null))
  if (!member || isAutomodExempt(member)) return false
  if (isChannelExempt(getAutomodExemptions(msg.guild.id), 'spam', msg.channel.id, msg.channel.parentId)) return false

  const { content } = readable(msg)
  const files = [msg, ...(msg.messageSnapshots?.values() ?? [])].flatMap((m: any) => [...(m.attachments?.values() ?? [])])
  const hit = spamWatch.record({
    guildId: msg.guild.id,
    userId: msg.author.id,
    channelId: msg.channel.id,
    messageId: msg.id,
    content,
    attachments: files.map((a: any) => ({ name: a.name ?? '', size: a.size ?? 0 })),
    now: Date.now(),
  })
  if (!hit) return false

  await Promise.all(
    hit.entries.map(async (e) => {
      if (e.messageId === msg.id) return msg.delete().catch(() => {})
      const ch = msg.guild.channels.cache.get(e.channelId)
      if (ch?.isTextBased()) await ch.messages.delete(e.messageId).catch(() => {})
    }),
  )

  let outcome = 'messages deleted'
  if (member.moderatable && isSafeForAutoAction(member)) {
    const ok = await member
      .timeout(SPAM_TIMEOUT_MS, 'Automod: cross-channel spam')
      .then(() => true)
      .catch(() => false)
    if (ok) outcome = `messages deleted, timed out for ${formatDuration(SPAM_TIMEOUT_MS)}`
  }
  await logModAction(msg.guild.id, 'Cross-Channel Spam', [
    { name: 'User', value: `${msg.author.username} (${msg.author.id})` },
    { name: 'Channels', value: hit.channelIds.map((id) => `<#${id}>`).join(' '), inline: true },
    { name: 'Copies', value: String(hit.entries.length), inline: true },
    { name: 'Action', value: outcome },
    { name: 'Message', value: clip(content || '(attachment only)', 1000) },
  ], Colors.Orange, 'automod')
  return true
}

export async function scanMessage(msg: any, settings: ReturnType<typeof getGuildSettings>) {
  if (!msg.author || msg.author.bot) return
  if (await handlePotentialScam(msg, settings)) return
  if (await handleWordFilter(msg, settings)) return
  if (await handleLinkScam(msg, settings)) return
  if (await handleSpamWatch(msg, settings)) return
  await handleAutomodMessage(msg, settings)
}

export async function handleMessage(msg: any) {
  if (!msg.guild || msg.author?.bot) return
  const settings = getGuildSettings(msg.guild.id)
  cacheMessage(msg, settings)
  await scanMessage(msg, settings)
}
