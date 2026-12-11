import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Colors } from 'discord.js'
import { StampedEmbed } from './embed.js'
import { describeFilterRow, paginateLines, type StoredFilter } from './wordfilter.js'

export const FILTER_PAGE_PREFIX = 'wfl:'

export type FilterPageState = { page: number; ownerId: string }

// button ids carry the page and who opened it, so paging needs no stored session and survives a restart
export const encodeFilterPageId = (state: FilterPageState) => `${FILTER_PAGE_PREFIX}${state.page}:${state.ownerId}`

export function decodeFilterPageId(id: string): FilterPageState | null {
  const m = /^wfl:(\d{1,6}):(\d{1,20})$/.exec(id)
  return m ? { page: Number(m[1]), ownerId: m[2] } : null
}

export function buildFilterPage(args: { rows: StoredFilter[]; page: number; ownerId: string }) {
  const { rows, ownerId } = args
  const pages = paginateLines(rows.map((r) => describeFilterRow(r)))
  const count = Math.max(1, pages.length)
  const page = Math.min(Math.max(0, Math.trunc(args.page) || 0), count - 1)

  const embed = new StampedEmbed()
    .setColor(Colors.Blurple)
    .setTitle('Word Filters')
    .setDescription(rows.length ? pages[page].join('\n') : '*No filters yet. Add words with /wordfilter addwords.*')
    .setFooter({ text: rows.length ? `Page ${page + 1} of ${count} | ${rows.length} filter${rows.length === 1 ? '' : 's'}` : 'No filters' })

  const components =
    count > 1
      ? [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setCustomId(encodeFilterPageId({ page: page - 1, ownerId }))
              .setLabel('Previous')
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page === 0),
            new ButtonBuilder()
              .setCustomId(`${FILTER_PAGE_PREFIX}indicator`)
              .setLabel(`${page + 1} / ${count}`)
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(true),
            new ButtonBuilder()
              .setCustomId(encodeFilterPageId({ page: page + 1, ownerId }))
              .setLabel('Next')
              .setStyle(ButtonStyle.Primary)
              .setDisabled(page >= count - 1),
          ),
        ]
      : []

  return { embeds: [embed], components }
}
