import { type Guild, type GuildMember, type Message, type MessageReaction, type PartialMessageReaction, type PartialUser, PermissionsBitField, type User } from 'discord.js'
import { isChannelExempt } from './automod.js'
import { client } from './client.js'
import { getLogChannel } from './modlog.js'
import { emojiKey } from './reactionroles.js'
import { isSafeForAutoAction } from './scamscan.js'
import { store } from './store.js'
import {
  type Ballot,
  VOTE_BREAKER_MAX,
  VOTE_BREAKER_WINDOW_MS,
  VOTE_COOLDOWN_MS,
  VOTE_MUTE_DM,
  type VoteEmojis,
  type VoteMuteEmbedContext,
  type VoteMuteRow,
  buildVoteMuteButtons,
  buildVoteMuteEmbed,
  isMessageVotable,
  resolveVoteEmojis,
  tallyBallots,
  thresholdReached,
  voterIneligibility,
} from './votemute.js'

const {
  getGuildSettings,
  getAutomodExemptions,
  upsertVoteBallot,
  deleteVoteBallot,
  deleteVoteBallotsForMessage,
  listVoteBallots,
  claimVoteMute,
  getVoteMute,
  getVoteMuteForMessage,
  setVoteMuteStatus,
  setVoteMuteReviewMessage,
  countRecentVoteMutes,
  hasRecentVoteMuteFor,
} = store

const NOTICE_LIFETIME_MS = 10_000
const breakerAlertedAt = new Map<string, number>()

// staff are never vote-muted, and neither is anyone the bot could not act on anyway
function isImmune(target: GuildMember): boolean {
  return !isSafeForAutoAction(target) || target.permissions.has(PermissionsBitField.Flags.ManageMessages)
}

async function postReview(row: VoteMuteRow, ctx: VoteMuteEmbedContext) {
  const channel = await getLogChannel(row.guild_id)
  if (!channel) return
  const sent = await channel.send({ embeds: [buildVoteMuteEmbed(row, ctx)], components: [buildVoteMuteButtons(row)] }).catch(() => null)
  if (sent) setVoteMuteReviewMessage.run(channel.id, sent.id, row.id)
}

async function actOnVote(message: Message, guild: Guild, red: string[], green: string[], emojis: VoteEmojis) {
  const settings = getGuildSettings(guild.id)
  const target = await guild.members.fetch(message.author.id).catch(() => null)
  if (!target || isImmune(target) || target.isCommunicationDisabled()) return

  const now = Date.now()
  if (hasRecentVoteMuteFor.get(guild.id, target.id, now - VOTE_COOLDOWN_MS)) return
  // a mute nobody can review is never applied
  if (!(await getLogChannel(guild.id))) return

  const recent = (countRecentVoteMutes.get(guild.id, now - VOTE_BREAKER_WINDOW_MS) as { count: number }).count
  const blocked = recent >= VOTE_BREAKER_MAX
  const minutes = settings.votemute_minutes

  const claim = claimVoteMute.run({
    guild_id: guild.id,
    channel_id: message.channel.id,
    message_id: message.id,
    target_id: target.id,
    target_tag: target.user.username,
    content: message.content ?? '',
    red_voters: JSON.stringify(red),
    green_voters: JSON.stringify(green),
    status: blocked ? 'blocked' : 'pending',
    created_at_ms: now,
    ends_at_ms: blocked ? null : now + minutes * 60_000,
  })
  if (!claim.changes) return
  const id = Number(claim.lastInsertRowid)
  const row = getVoteMute.get(id) as VoteMuteRow

  if (blocked) {
    const lastAlert = breakerAlertedAt.get(guild.id) ?? 0
    if (now - lastAlert > VOTE_BREAKER_WINDOW_MS) {
      breakerAlertedAt.set(guild.id, now)
      await postReview(row, {
        emojis,
        reason: `${recent} vote mutes already happened in the last hour, which is more likely a brigade than a troll. Nobody was muted. Check the message and use /timeout if it deserves one.`,
      })
    }
    return
  }

  try {
    await target.timeout(minutes * 60_000, `Vote mute #${id} (${red.length} votes to mute, ${green.length} to keep)`)
  } catch {
    setVoteMuteStatus.run('failed', id)
    await postReview({ ...row, status: 'failed' }, {
      emojis,
      reason: 'I could not time that member out. Check that I have Moderate Members and a role above theirs.',
    })
    return
  }

  await target.user.send(VOTE_MUTE_DM(guild.name, minutes)).catch(() => {})
  const noticeText = `<@${target.id}> was muted for ${minutes} minute${minutes === 1 ? '' : 's'} by a member vote. Moderators will review it.`
  const notice = message.channel.isSendable() ? await message.channel.send(noticeText).catch(() => null) : null
  if (notice) setTimeout(() => notice.delete().catch(() => {}), NOTICE_LIFETIME_MS).unref()
  await postReview(row, { emojis })
}

export async function handleVoteReaction(reaction: MessageReaction | PartialMessageReaction, user: User | PartialUser, adding: boolean) {
  if (user.bot) return
  const guildId = reaction.message.guildId
  if (!guildId) return
  const settings = getGuildSettings(guildId)
  if (!settings.votemute_enabled) return

  const key = emojiKey(reaction.emoji)
  if (!key) return
  const emojis = resolveVoteEmojis(settings)
  const vote = key === emojis.red.key ? 'red' : key === emojis.green.key ? 'green' : null
  if (!vote) return

  if (!adding) {
    deleteVoteBallot.run(reaction.message.id, user.id, vote)
    return
  }

  // the age comes from the message id, so this turns old messages away before any fetch. the keep
  // emoji is a common reaction and has to stay free on messages nobody can vote on
  const now = Date.now()
  if (!isMessageVotable(reaction.message.createdTimestamp, now)) return

  const guild = client.guilds.cache.get(guildId)
  if (!guild) return
  const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message
  if (!message?.author || message.author.bot) return

  const parentId = 'parentId' in message.channel ? message.channel.parentId : null
  if (isChannelExempt(getAutomodExemptions(guildId), 'votemute', message.channel.id, parentId)) return
  if (getVoteMuteForMessage.get(guildId, message.id)) return

  const voter = await guild.members.fetch(user.id).catch(() => null)
  if (!voter) return
  const problem = voterIneligibility({
    isBot: user.bot,
    voterId: user.id,
    targetId: message.author.id,
    joinedAtMs: voter.joinedTimestamp,
    now,
    minMemberHours: settings.votemute_min_member_hours,
  })
  if (problem) return

  upsertVoteBallot.run({ guild_id: guildId, message_id: message.id, user_id: user.id, vote, created_at_ms: now })
  // one vote per person: taking the other side removes the earlier reaction
  const other = vote === 'red' ? emojis.green : emojis.red
  for (const r of message.reactions.cache.values()) {
    if (emojiKey(r.emoji) === other.key) await r.users.remove(user.id).catch(() => {})
  }

  const { red, green } = tallyBallots(listVoteBallots.all(message.id) as Ballot[])
  if (!thresholdReached(red.length, green.length, settings.votemute_threshold)) return
  await actOnVote(message, guild, red, green, emojis)
}

client.on('messageReactionAdd', (reaction, user) => {
  handleVoteReaction(reaction, user, true).catch((err) => console.error('[votemute] vote failed:', err))
})

client.on('messageReactionRemove', (reaction, user) => {
  handleVoteReaction(reaction, user, false).catch((err) => console.error('[votemute] unvote failed:', err))
})

client.on('messageDelete', (msg) => {
  deleteVoteBallotsForMessage.run(msg.id)
})

client.on('messageDeleteBulk', (msgs) => {
  for (const id of msgs.keys()) deleteVoteBallotsForMessage.run(id)
})
