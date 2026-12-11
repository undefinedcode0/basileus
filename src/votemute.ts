import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Colors } from 'discord.js'
import { StampedEmbed } from './embed.js'
import { jumpToContextRow, quoteBlock } from './messagehelpers.js'
import { parseEmojiInput, type ParsedEmoji } from './reactionroles.js'
import { clip } from './util.js'

export const DEFAULT_RED_EMOJI = '🚩'
export const DEFAULT_GREEN_EMOJI = '✅'

export const THRESHOLD_MIN = 3
export const THRESHOLD_MAX = 25
export const MUTE_MINUTES_MIN = 1
export const MUTE_MINUTES_MAX = 60
export const MIN_MEMBER_HOURS_MAX = 720

// the mute needs this many red votes for every green one, on top of the threshold
export const VOTE_RATIO = 2
// only recent messages can be voted on, so nobody can dig an old message out of the history
export const VOTE_MESSAGE_MAX_AGE_MS = 2 * 60 * 60_000
// someone who was just vote-muted cannot be vote-muted again for this long
export const VOTE_COOLDOWN_MS = 60 * 60_000
// more vote-mutes than this in a server within the window is more likely a brigade than a real troll
export const VOTE_BREAKER_MAX = 4
export const VOTE_BREAKER_WINDOW_MS = 60 * 60_000
export const VOTE_BALLOT_RETENTION_MS = 24 * 60 * 60_000

export type VoteSettings = {
  votemute_red_emoji: string | null
  votemute_green_emoji: string | null
}

export type VoteEmojis = { red: ParsedEmoji; green: ParsedEmoji }

// a stored emoji that no longer parses falls back to the default, so a bad setting never silently turns voting off
export function resolveVoteEmojis(settings: VoteSettings): VoteEmojis {
  const red = parseEmojiInput(settings.votemute_red_emoji ?? DEFAULT_RED_EMOJI) ?? parseEmojiInput(DEFAULT_RED_EMOJI)!
  const green = parseEmojiInput(settings.votemute_green_emoji ?? DEFAULT_GREEN_EMOJI) ?? parseEmojiInput(DEFAULT_GREEN_EMOJI)!
  return { red, green }
}

export type Ballot = { user_id: string; vote: 'red' | 'green' }

export function tallyBallots(ballots: Ballot[]): { red: string[]; green: string[] } {
  return {
    red: ballots.filter((b) => b.vote === 'red').map((b) => b.user_id),
    green: ballots.filter((b) => b.vote === 'green').map((b) => b.user_id),
  }
}

export const thresholdReached = (red: number, green: number, threshold: number) => red >= threshold && red >= VOTE_RATIO * green

export function voterIneligibility(args: {
  isBot: boolean
  voterId: string
  targetId: string
  joinedAtMs: number | null
  now: number
  minMemberHours: number
}): string | null {
  if (args.isBot) return 'bots cannot vote'
  if (args.voterId === args.targetId) return 'the author cannot vote on their own message'
  if (args.minMemberHours > 0) {
    if (args.joinedAtMs === null) return 'join time unknown'
    if (args.now - args.joinedAtMs < args.minMemberHours * 3_600_000) return 'not in the server long enough'
  }
  return null
}

export const isMessageVotable = (createdAtMs: number, now: number) => now - createdAtMs <= VOTE_MESSAGE_MAX_AGE_MS

export type VoteMuteStatus = 'pending' | 'upheld' | 'overturned' | 'blocked' | 'failed'

export type VoteMuteRow = {
  id: number
  guild_id: string
  channel_id: string
  message_id: string
  target_id: string
  target_tag: string
  content: string
  red_voters: string
  green_voters: string
  status: VoteMuteStatus
  created_at_ms: number
  ends_at_ms: number | null
  resolved_by: string | null
  resolved_at_ms: number | null
  review_channel_id: string | null
  review_message_id: string | null
}

export type VoteMuteButtonKind = 'uphold' | 'overturn'

export const voteMuteCustomId = (kind: VoteMuteButtonKind, id: number) => `votemute:${kind}:${id}`

export function parseVoteMuteCustomId(customId: string): { kind: VoteMuteButtonKind; id: number } | null {
  const m = /^votemute:(uphold|overturn):(\d{1,12})$/.exec(customId)
  return m ? { kind: m[1] as VoteMuteButtonKind, id: Number(m[2]) } : null
}

export const VOTE_MUTE_DM = (guildName: string, minutes: number) =>
  `Members of **${guildName}** voted to mute you, so you have been timed out for ${minutes} minute${minutes === 1 ? '' : 's'}. A moderator will review it.`

export const VOTE_MUTE_OVERTURNED_DM = (guildName: string) =>
  `A moderator in **${guildName}** reviewed the vote that muted you and overturned it. Your timeout was lifted.`

const unixSeconds = (ms: number) => Math.floor(ms / 1000)

const mentions = (ids: string[]) => (ids.length ? clip(ids.map((id) => `<@${id}>`).join(' '), 1000) : 'none')

export const muteMinutesOf = (row: Pick<VoteMuteRow, 'created_at_ms' | 'ends_at_ms'>): number | null =>
  row.ends_at_ms ? Math.round((row.ends_at_ms - row.created_at_ms) / 60_000) : null

export type VoteMuteEmbedContext = {
  emojis: VoteEmojis
  reason?: string
  timeoutLifted?: boolean
  dmDelivered?: boolean
  warned?: boolean
}

export function buildVoteMuteEmbed(row: VoteMuteRow, ctx: VoteMuteEmbedContext): StampedEmbed {
  const red = JSON.parse(row.red_voters) as string[]
  const green = JSON.parse(row.green_voters) as string[]
  const title =
    row.status === 'blocked'
      ? `Vote Mute Paused - #${row.id}`
      : row.status === 'failed'
        ? `Vote Mute Failed - #${row.id}`
        : `Vote Mute #${row.id}${muteMinutesOf(row) ? ` - ${muteMinutesOf(row)}m Timeout` : ''}`
  const color =
    row.status === 'upheld'
      ? Colors.Red
      : row.status === 'overturned'
        ? Colors.Green
        : row.status === 'pending'
          ? Colors.Yellow
          : Colors.Orange

  const embed = new StampedEmbed()
    .setColor(color)
    .setTitle(title)
    .addFields(
      { name: 'User', value: `<@${row.target_id}> (${row.target_tag}, ${row.target_id})` },
      { name: 'Channel', value: `<#${row.channel_id}>`, inline: true },
      ...(row.ends_at_ms && (row.status === 'pending' || row.status === 'upheld')
        ? [{ name: 'Mute ends', value: `<t:${unixSeconds(row.ends_at_ms)}:R>`, inline: true }]
        : []),
      { name: 'Votes', value: `${ctx.emojis.red.react} ${red.length} | ${ctx.emojis.green.react} ${green.length}`, inline: true },
      { name: `Voted to mute (${red.length})`, value: mentions(red) },
      { name: `Voted to keep (${green.length})`, value: mentions(green) },
      { name: 'Message', value: quoteBlock(row.content || '(attachment only)') },
    )
    .stampAt(row.created_at_ms)

  if (ctx.reason) embed.addFields({ name: 'Why', value: clip(ctx.reason, 500) })

  if (row.status === 'upheld' || row.status === 'overturned') {
    const verb = row.status === 'upheld' ? 'Upheld' : 'Overturned'
    embed.addFields({ name: verb, value: `by <@${row.resolved_by}>${row.resolved_at_ms ? ` <t:${unixSeconds(row.resolved_at_ms)}:R>` : ''}` })
    if (row.status === 'upheld' && ctx.warned !== undefined) {
      embed.addFields({ name: 'Warning', value: ctx.warned ? 'Recorded' : 'Could not be recorded', inline: true })
    }
    if (row.status === 'overturned') {
      if (ctx.timeoutLifted !== undefined) {
        embed.addFields({
          name: 'Timeout',
          value: ctx.timeoutLifted ? 'Lifted' : 'Could not be lifted, they may have left or the timeout already ended',
          inline: true,
        })
      }
      if (ctx.dmDelivered !== undefined) {
        embed.addFields({ name: 'DM', value: ctx.dmDelivered ? 'Delivered' : 'Not delivered', inline: true })
      }
    }
  }
  return embed
}

// Uphold is gray and Overturn is green. once a review is settled only the jump link is left
export function buildVoteMuteButtons(row: Pick<VoteMuteRow, 'id' | 'guild_id' | 'channel_id' | 'message_id' | 'status'>) {
  const jump = jumpToContextRow(row.guild_id, row.channel_id, row.message_id)
  if (row.status !== 'pending') return jump
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(voteMuteCustomId('uphold', row.id)).setLabel('Uphold').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(voteMuteCustomId('overturn', row.id)).setLabel('Overturn').setStyle(ButtonStyle.Success),
    ...jump.components,
  )
}
