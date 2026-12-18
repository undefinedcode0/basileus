import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js'
import { clip } from './util.js'

export const jumpToContextRow = (guildId: string, channelId: string, messageId: string) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel('Jump to Context')
      .setStyle(ButtonStyle.Link)
      .setURL(`https://discord.com/channels/${guildId}/${channelId}/${messageId}`),
  )

export const messageLogStamp = (authorId: string | null, messageId: string) => ({
  name: '\u200b',
  value: `-# Author: ${authorId ?? 'unknown'} | Message ID: ${messageId}\n-# <t:${Math.floor(Date.now() / 1000)}:f>`,
  inline: false,
})

// discord rejects an embed field with an empty value, and a failed log send is swallowed, so an image-only message would never get logged
export const logField = (text: string | null | undefined, whenMissing: string, whenEmpty = '(no text)') =>
  text == null ? whenMissing : text.trim() ? text.slice(0, 1024) : whenEmpty

export function attachmentsToJson(msg: any) {
  const atts = msg?.attachments
    ? [...msg.attachments.values()].map((a: any) => ({
        url: a.url,
        name: a.name,
        contentType: a.contentType,
        size: a.size,
      }))
    : []
  return atts.length ? JSON.stringify(atts) : null
}

export const FRESH_EDIT_WINDOW_MS = 60_000

// discord stamps a real edit with edited_timestamp = now, while link previews and media refreshes leave it alone
export const isFreshEdit = (editedTimestamp: number | null | undefined, now = Date.now()) =>
  editedTimestamp != null && Math.abs(now - editedTimestamp) <= FRESH_EDIT_WINDOW_MS

export const isEmptyDeleteReport = (report: {
  authorId: string | null
  content: string | null
  attachmentCount: number
  executorTag: string | null
}) => !report.authorId && !report.content?.trim() && report.attachmentCount === 0 && !report.executorTag

// links are defanged and the text sits in a code block, so nobody clicks a scam from a log channel
export const quoteBlock = (text: string, max = 800) =>
  `\`\`\`${clip(text.replace(/https?:\/\//gi, (m) => m.replace(/tt/i, 'xx')).replace(/`{3}/g, "'''"), max)}\`\`\``
