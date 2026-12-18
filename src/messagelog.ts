import { AuditLogEvent, Colors, EmbedBuilder } from 'discord.js'
import { client } from './client.js'
import { attachmentsToJson, isEmptyDeleteReport, isFreshEdit, jumpToContextRow, logField, messageLogStamp } from './messagehelpers.js'
import { cacheMessage, scanMessage } from './messagescan.js'
import { getLogChannel } from './modlog.js'
import { diffWords, renderDiffSide } from './util.js'
import { store } from './store.js'

const { insertAudit, getGuildSettings, getCachedMessage } = store

async function tryGetDeleteExecutorTag(msgGuild: any, channelId: string) {
  try {
    const logs = await msgGuild.fetchAuditLogs({
      type: AuditLogEvent.MessageDelete,
      limit: 1,
    })
    const entry = logs.entries.first()
    if (!entry) return null
    const recent = Date.now() - entry.createdTimestamp < 5000
    const sameChannel = (entry.extra as any)?.channel?.id === channelId
    if (!recent || !sameChannel) return null
    const exec = entry.executor
    return exec ? `${exec.username} (${exec.id})` : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Message event logging (unchanged - these already used embeds)
// ---------------------------------------------------------------------------

client.on('messageUpdate', async (oldMsg, newMsg) => {
  if (!newMsg.guild) return
  if (newMsg.author?.bot) return

  // discord.js's own cache is empty after every restart; our persisted copy
  // (see message_cache in db.ts) is the real source of truth for "before" content.
  // The live oldMsg still gets tried first since it's free when actually present.
  const cachedBefore = getCachedMessage.get(newMsg.id) as { content: string } | undefined
  const oldContent = (oldMsg.partial ? null : oldMsg.content) ?? cachedBefore?.content ?? null
  const newContent = newMsg.content ?? null
  if (oldContent === newContent) return

  const beforeUnknown = oldContent === null
  if (beforeUnknown && !newMsg.partial && !isFreshEdit(newMsg.editedTimestamp)) return

  const fullNewMsg = newMsg.partial ? await newMsg.fetch().catch(() => null) : newMsg
  if (fullNewMsg?.author?.bot) return
  if (beforeUnknown && !isFreshEdit((fullNewMsg ?? newMsg).editedTimestamp)) return
  if (fullNewMsg) {
    const settings = getGuildSettings(newMsg.guild.id)
    cacheMessage(fullNewMsg, settings) // upsert so the NEXT edit/delete has this content to read
    scanMessage(fullNewMsg, settings).catch((err) => console.error('[messageUpdate] scan handler error:', err))
  }

  insertAudit.run({
    event_type: 'edit',
    message_id: newMsg.id,
    guild_id: newMsg.guild.id,
    channel_id: newMsg.channel.id,
    author_id: newMsg.author?.id ?? null,
    author_tag: newMsg.author?.username ?? null,
    content_before: oldContent,
    content_after: newContent,
    attachments_json: attachmentsToJson(newMsg),
    message_created_at_ms: newMsg.createdTimestamp ?? null,
    event_at_ms: Date.now(),
  })

  const logChannel = await getLogChannel(newMsg.guild.id, 'messages')
  if (!logChannel) return

  // highlight what actually changed (bold+underline) rather than dumping two
  // plain text blobs - falls back to plain clipped text if either side is
  // missing, or if the diff-marked text would blow the 1024-char field limit
  // (safer than truncating mid-token and corrupting the markdown)
  let beforeDisplay = logField(oldContent, '(unknown / uncached)')
  let afterDisplay = logField(newContent, '(no text)')
  if (oldContent && newContent) {
    const ops = diffWords(oldContent, newContent)
    const diffBefore = renderDiffSide(ops, 'before')
    const diffAfter = renderDiffSide(ops, 'after')
    if (diffBefore.length <= 1024 && diffAfter.length <= 1024) {
      beforeDisplay = diffBefore
      afterDisplay = diffAfter
    }
  }

  const e = new EmbedBuilder()
    .setTitle('Message Edited...')
    .setColor(Colors.Orange)
    .addFields(
      { name: 'Author', value: newMsg.author ? `${newMsg.author.username} (${newMsg.author.id})` : 'unknown', inline: false },
      { name: 'Channel', value: `<#${newMsg.channel.id}>`, inline: true },
      { name: 'Before', value: beforeDisplay, inline: false },
      { name: 'After', value: afterDisplay, inline: false },
      messageLogStamp(newMsg.author?.id ?? null, newMsg.id),
    )

  await logChannel
    .send({ embeds: [e], components: [jumpToContextRow(newMsg.guild.id, newMsg.channel.id, newMsg.id)] })
    .catch((err) => console.error('[messageUpdate] log send failed:', err))
})

client.on('messageDelete', async (msg) => {
  if (!msg.guild) return
  if (msg.author?.bot) return

  // cacheMessage() only ever stores human (non-bot) authors, so a cache hit is
  // already known-safe here without re-checking bot status against it
  const cached = getCachedMessage.get(msg.id) as
    | { author_id: string; author_tag: string; content: string; attachments_json: string | null }
    | undefined

  const content = (msg.partial ? null : msg.content) ?? cached?.content ?? null
  const attachmentsJson = (msg.partial ? null : attachmentsToJson(msg)) ?? cached?.attachments_json ?? null
  const authorId = msg.author?.id ?? cached?.author_id ?? null
  const authorTag = msg.author?.username ?? cached?.author_tag ?? null

  insertAudit.run({
    event_type: 'delete',
    message_id: msg.id,
    guild_id: msg.guild.id,
    channel_id: msg.channel.id,
    author_id: authorId,
    author_tag: authorTag,
    content_before: content,
    content_after: null,
    attachments_json: attachmentsJson,
    message_created_at_ms: msg.createdTimestamp ?? null,
    event_at_ms: Date.now(),
  })

  const logChannel = await getLogChannel(msg.guild.id, 'messages')
  if (!logChannel) return

  const executorTag = await tryGetDeleteExecutorTag(msg.guild, msg.channel.id)

  const attachments: Array<{ url: string; name: string; contentType: string | null; size: number }> =
    attachmentsJson ? JSON.parse(attachmentsJson) : []

  if (isEmptyDeleteReport({ authorId, content, attachmentCount: attachments.length, executorTag })) return

  const imageAttachment = attachments.find((a) =>
    a.contentType?.startsWith('image/'),
  )
  const nonImageAttachments = attachments.filter((a) =>
    !a.contentType?.startsWith('image/'),
  )

  const e = new EmbedBuilder()
    .setTitle('Message Deleted...')
    .setColor(Colors.Red)
    .addFields(
      { name: 'Author', value: authorId ? `${authorTag} (${authorId})` : 'unknown', inline: false },
      { name: 'Channel', value: `<#${msg.channel.id}>`, inline: true },
      { name: 'Deleted By', value: executorTag ?? 'unknown', inline: true },
      { name: 'Content', value: logField(content, '(unknown / uncached)'), inline: false },
    )

  if (imageAttachment) {
    e.setImage(imageAttachment.url)
  }

  // List any non-image attachments (files, audio, video, etc.) as plain links
  if (nonImageAttachments.length > 0) {
    const list = nonImageAttachments.map((a) => `[${a.name}](${a.url})`).join('\n')
    e.addFields({ name: 'Attachments', value: list.slice(0, 1024), inline: false })
  }

  // If there were multiple images, list the rest as links too
  const extraImages = attachments.filter(
    (a) => a.contentType?.startsWith('image/') && a !== imageAttachment,
  )
  if (extraImages.length > 0) {
    const list = extraImages.map((a) => `[${a.name}](${a.url})`).join('\n')
    e.addFields({ name: 'Additional Images', value: list.slice(0, 1024), inline: false })
  }

  e.addFields(messageLogStamp(authorId, msg.id))

  await logChannel
    .send({ embeds: [e], components: [jumpToContextRow(msg.guild.id, msg.channel.id, msg.id)] })
    .catch((err) => console.error('[messageDelete] log send failed:', err))
})
