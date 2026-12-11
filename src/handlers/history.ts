import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { MAX_HISTORY_ENTRIES } from '../commands.js'
import { embed } from '../embed.js'
import { formatModNote, type ModNoteRow } from '../modnotes.js'
import { clip, diffWords, renderDiffSide } from '../util.js'
import { store } from '../store.js'

const { listAuditForUser, countAuditForUser, listModNotes, countModNotes } = store

export async function handleHistory(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  if (!interaction.memberPermissions?.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const target = interaction.options.getUser('user', true)
  const typeFilter = interaction.options.getString('type') as 'edit' | 'delete' | null
  // defensive clamp, not just trust of the slash command's own setMaxValue - the
  // embed below adds one field per entry plus 3 static fields plus a possible
  // "Note" field, and Discord hard-caps an embed at 25 fields total
  const limit = Math.min(interaction.options.getInteger('limit') ?? 10, MAX_HISTORY_ENTRIES)
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const member = await guild.members.fetch(target.id).catch(() => null)

  const rows = listAuditForUser.all(guild.id, target.id, { event_type: typeFilter, limit }) as Array<{
    event_type: 'edit' | 'delete'
    channel_id: string
    content_before: string | null
    content_after: string | null
    attachments_json: string | null
    event_at_ms: number
  }>
  const total = (countAuditForUser.get(guild.id, target.id, { event_type: typeFilter }) as { count: number }).count

  const e = embed
    .info(`Edit/Delete History - ${target.username}`)
    .addFields(
      { name: 'User', value: `${target.username} (${target.id})`, inline: true },
      { name: 'In this server', value: member ? 'yes' : 'no (not a current member)', inline: true },
      { name: 'Total matching events', value: `${total}`, inline: true },
    )

  // notes are private: only shown when this reply is ephemeral
  if (ephemeral) {
    const noteTotal = (countModNotes.get(guild.id, target.id) as { count: number }).count
    if (noteTotal > 0) {
      const recent = listModNotes.all(guild.id, target.id, 3, 0) as ModNoteRow[]
      const more = noteTotal > recent.length ? `\n-# Showing the latest ${recent.length}, /note list has all ${noteTotal}.` : ''
      e.setDescription(`**Mod notes (${noteTotal})**\n${recent.map((n) => formatModNote(n, 200)).join('\n\n')}${more}`)
    }
  }

  if (rows.length === 0) {
    e.addFields({ name: 'No events found', value: 'Nothing recorded for this user yet.' })
  } else {
    for (const row of rows) {
      const ts = `<t:${Math.floor(row.event_at_ms / 1000)}:R>`
      const atts = row.attachments_json ? (JSON.parse(row.attachments_json) as Array<{ name: string }>) : []
      const attNote = atts.length ? ` (+${atts.length} attachment${atts.length === 1 ? '' : 's'})` : ''

      let value: string
      if (row.event_type === 'edit') {
        let beforeDisplay = clip(row.content_before || '(empty)', 300)
        let afterDisplay = clip(row.content_after || '(empty)', 300)
        if (row.content_before && row.content_after) {
          const ops = diffWords(row.content_before, row.content_after)
          const diffBefore = renderDiffSide(ops, 'before')
          const diffAfter = renderDiffSide(ops, 'after')
          if (diffBefore.length <= 300 && diffAfter.length <= 300) {
            beforeDisplay = diffBefore
            afterDisplay = diffAfter
          }
        }
        value = `Before: ${beforeDisplay}\nAfter: ${afterDisplay}${attNote}`
      } else {
        value = `Content: ${clip(row.content_before || '(empty)', 300)}${attNote}`
      }

      e.addFields({
        name: `${row.event_type === 'edit' ? 'Edited' : 'Deleted'} in <#${row.channel_id}> - ${ts}`,
        value,
      })
    }
    if (total > rows.length) {
      e.addFields({ name: 'Note', value: `Showing ${rows.length} of ${total}. Raise \`limit\` (max ${MAX_HISTORY_ENTRIES}) to see more.` })
    }
  }

  await interaction.reply({ embeds: [e], flags: ephemeral ? MessageFlags.Ephemeral : undefined })
}
