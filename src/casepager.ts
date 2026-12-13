import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Colors } from 'discord.js'
import { StampedEmbed } from './embed.js'
import { clip } from './util.js'

export const PAGE_SIZE = 10

export type CaseActionFilter = 'ban' | 'kick' | null
export type PagerFilters = { userId: string | null; action: CaseActionFilter }
export type PagerState = { page: number; filters: PagerFilters; ownerId: string }

export type PagerRow = {
  case_number: number
  action_type: string
  target_id: string
  target_tag: string
  moderator_id: string
  moderator_tag: string
  reason: string
  created_at_ms: number
}

export const pageCount = (total: number) => Math.max(1, Math.ceil(total / PAGE_SIZE))

export const clampPage = (page: number, total: number) => Math.min(Math.max(0, Math.trunc(page) || 0), pageCount(total) - 1)

// button ids carry the whole view state, so paging needs no stored session and keeps
// working after a restart. a user id of 0 means "no user filter"
export function encodeCasesId(state: PagerState): string {
  const action = state.filters.action === 'ban' ? 'b' : state.filters.action === 'kick' ? 'k' : 'a'
  return `cases:${state.page}:${state.filters.userId ?? '0'}:${action}:${state.ownerId}`
}

export function decodeCasesId(id: string): PagerState | null {
  const m = /^cases:(\d{1,6}):(\d{1,20}):([abk]):(\d{1,20})$/.exec(id)
  if (!m) return null
  return {
    page: Number(m[1]),
    filters: { userId: m[2] === '0' ? null : m[2], action: m[3] === 'b' ? 'ban' : m[3] === 'k' ? 'kick' : null },
    ownerId: m[4],
  }
}

const escapeMd = (s: string) => s.replace(/[\\*_~`|>[\]]/g, '\\$&')

export function formatCaseLine(row: PagerRow): string {
  const action = row.action_type === 'ban' ? 'Ban' : 'Kick'
  const when = row.created_at_ms > 0 ? `<t:${Math.floor(row.created_at_ms / 1000)}:d>` : 'date unknown'
  const moderator = row.moderator_id === '0' ? 'unknown moderator' : escapeMd(row.moderator_tag)
  const reason = escapeMd(clip(row.reason.replace(/\s+/g, ' ').trim(), 100))
  return `**#${row.case_number}** ${action} - ${escapeMd(row.target_tag)} (${row.target_id}) - by ${moderator} - ${when}\n> ${reason}`
}

function filterLine(filters: PagerFilters): string | null {
  const parts: string[] = []
  if (filters.userId) parts.push(`for <@${filters.userId}>`)
  if (filters.action) parts.push(`${filters.action}s only`)
  return parts.length ? `Filtered: ${parts.join(', ')}` : null
}

export function buildCasesPage(args: { rows: PagerRow[]; total: number; page: number; filters: PagerFilters; ownerId: string }) {
  const { rows, total, filters, ownerId } = args
  const page = clampPage(args.page, total)
  const pages = pageCount(total)
  const filter = filterLine(filters)
  const body = rows.length ? rows.map(formatCaseLine).join('\n\n') : 'No cases found.'

  const embed = new StampedEmbed()
    .setColor(Colors.Blurple)
    .setTitle('Cases')
    .setDescription(filter ? `${filter}\n\n${body}` : body)
    .setFooter({ text: `Page ${page + 1} of ${pages} | ${total} case${total === 1 ? '' : 's'}` })

  const components =
    pages > 1
      ? [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(encodeCasesId({ page: page - 1, filters, ownerId }))
              .setLabel('Previous')
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page === 0),
            new ButtonBuilder()
              .setCustomId('cases:indicator')
              .setLabel(`${page + 1} / ${pages}`)
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(true),
            new ButtonBuilder()
              .setCustomId(encodeCasesId({ page: page + 1, filters, ownerId }))
              .setLabel('Next')
              .setStyle(ButtonStyle.Primary)
              .setDisabled(page >= pages - 1),
          ),
        ]
      : []

  return { embeds: [embed], components }
}