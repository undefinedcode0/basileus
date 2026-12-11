import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Colors,
  type EmbedBuilder,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js'
import { StampedEmbed } from './embed.js'

export type AppealAction = 'ban' | 'kick'
export type AppealStatus = 'offered' | 'submitted' | 'approved' | 'rejected'

export type AppealRow = {
  id: number
  guild_id: string
  user_id: string
  action: AppealAction
  action_reason: string
  moderator_id: string
  case_number: number | null
  status: AppealStatus
  appeal_text: string | null
  created_at_ms: number
  submitted_at_ms: number | null
  review_channel_id: string | null
  review_message_id: string | null
  resolved_by: string | null
  resolved_at_ms: number | null
  resolution_note: string | null
  invite_url: string | null
}

export const APPEAL_WINDOW_DAYS = 30
export const APPEAL_WINDOW_MS = APPEAL_WINDOW_DAYS * 24 * 60 * 60_000
export const APPEAL_TEXT_MIN = 10
export const APPEAL_TEXT_MAX = 1000
export const REJECT_NOTE_MAX = 500
export const APPROVAL_INVITE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60

// a join gate kick only offers appeals for a small burst: one that size could be real people caught
// out, a bigger one is a raid, and messaging dozens of fresh accounts at once is itself a way to get flagged
export const AUTO_APPEAL_MAX_BURST = 10

export const shouldOfferBurstAppeal = (kickCount: number) => kickCount >= 1 && kickCount <= AUTO_APPEAL_MAX_BURST

export type AppealButtonKind = 'approve' | 'reject' | 'rejectmodal'

export const appealCustomId = (kind: AppealButtonKind, id: number) => `appeal:${kind}:${id}`

export function parseAppealCustomId(customId: string): { kind: AppealButtonKind; id: number } | null {
  const m = /^appeal:(approve|reject|rejectmodal):(\d{1,12})$/.exec(customId)
  return m ? { kind: m[1] as AppealButtonKind, id: Number(m[2]) } : null
}

export const inviteUrl = (code: string) => `https://discord.gg/${code}`

export const permissionForAction = (action: AppealAction) =>
  action === 'ban' ? PermissionFlagsBits.BanMembers : PermissionFlagsBits.KickMembers

export const permissionLabel = (action: AppealAction) => (action === 'ban' ? 'Ban Members' : 'Kick Members')

export function isAppealOpen(row: Pick<AppealRow, 'status' | 'created_at_ms'>, now: number): boolean {
  return row.status === 'offered' && now - row.created_at_ms <= APPEAL_WINDOW_MS
}

const clipText = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text)

export const APPEAL_OFFER_DM = (appealId: number, serverInvite: string, site: string | null = null) =>
  `\n\nIf you think this was a mistake, you can appeal it. Join the appeals server (${serverInvite}), then run \`/appeal submit\` there with appeal ID **${appealId}**. Appeals stay open for ${APPEAL_WINDOW_DAYS} days.` +
  (site ? ` How appeals work: <${site}/appeals>` : '')

export const APPEAL_APPROVED_DM = (guildName: string, url: string | null) =>
  url
    ? `Your appeal for **${guildName}** was approved. Rejoin with this single-use invite (valid for 7 days): ${url}`
    : `Your appeal for **${guildName}** was approved. A moderator will send you an invite to rejoin.`

export const APPEAL_REJECTED_DM = (guildName: string, note: string | null) =>
  `Your appeal for **${guildName}** was reviewed and rejected.${note ? `\n\nModerator note: ${note}` : ''}`

export function appealStatusText(row: AppealRow, now: number): string {
  switch (row.status) {
    case 'offered':
      return now - row.created_at_ms > APPEAL_WINDOW_MS
        ? 'expired, the appeal window has closed'
        : 'open, waiting for you to send it with `/appeal submit`'
    case 'submitted':
      return 'submitted, waiting for the moderators to review it'
    case 'approved':
      return row.invite_url
        ? `approved. Rejoin with this single-use invite (valid for 7 days): ${row.invite_url}`
        : 'approved. Ask a moderator for an invite to rejoin'
    case 'rejected':
      return row.resolution_note ? `rejected. Moderator note: ${row.resolution_note}` : 'rejected'
  }
}

const unixSeconds = (ms: number) => Math.floor(ms / 1000)

export function buildReviewEmbed(row: AppealRow, ctx: { userTag: string; dmDelivered?: boolean }): EmbedBuilder {
  const label = row.action === 'ban' ? 'Ban' : 'Kick'
  const color = row.status === 'approved' ? Colors.Green : row.status === 'rejected' ? Colors.Red : Colors.Yellow
  const embed = new StampedEmbed()
    .setColor(color)
    .setTitle(`Appeal #${row.id} - ${label}${row.case_number ? ` (Case #${row.case_number})` : ''}`)
    .addFields(
      { name: 'User', value: `<@${row.user_id}> (${ctx.userTag}, ${row.user_id})` },
      { name: 'Actioned by', value: `<@${row.moderator_id}>`, inline: true },
      { name: 'Original reason', value: clipText(row.action_reason || 'none', 1000) },
      { name: 'Appeal', value: clipText(row.appeal_text || 'none', APPEAL_TEXT_MAX) },
    )
    .stampAt(row.submitted_at_ms ?? row.created_at_ms)

  if (row.status === 'approved' || row.status === 'rejected') {
    const verb = row.status === 'approved' ? 'Approved' : 'Rejected'
    embed.addFields({ name: verb, value: `by <@${row.resolved_by}>${row.resolved_at_ms ? ` <t:${unixSeconds(row.resolved_at_ms)}:R>` : ''}` })
    if (row.resolution_note) embed.addFields({ name: 'Note', value: clipText(row.resolution_note, REJECT_NOTE_MAX) })
    if (row.status === 'approved') {
      embed.addFields({
        name: 'Invite',
        value: row.invite_url ? 'Single-use invite created and sent' : 'Could not create an invite, send one manually',
        inline: true,
      })
    }
    if (ctx.dmDelivered !== undefined) {
      embed.addFields({
        name: 'DM',
        value: ctx.dmDelivered ? 'Delivered' : 'Not delivered, they can check with `/appeal status`',
        inline: true,
      })
    }
  }
  return embed
}

export function buildReviewButtons(id: number) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(appealCustomId('approve', id)).setLabel('Approve').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(appealCustomId('reject', id)).setLabel('Reject').setStyle(ButtonStyle.Danger),
  )
}

export function buildRejectModal(id: number) {
  return new ModalBuilder()
    .setCustomId(appealCustomId('rejectmodal', id))
    .setTitle(`Reject appeal #${id}`)
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('note')
          .setLabel('Reason shown to the user (optional)')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(REJECT_NOTE_MAX),
      ),
    )
}
