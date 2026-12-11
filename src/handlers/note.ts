import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { NOTES_PER_PAGE } from '../commands.js'
import { embed } from '../embed.js'
import { logModAction } from '../modlog.js'
import { formatModNote, type ModNoteRow } from '../modnotes.js'
import { store } from '../store.js'

const { addModNote, listModNotes, countModNotes, getModNote, deleteModNote } = store

export async function handleNote(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const actor = await guild.members.fetch(interaction.user.id)
  if (!actor.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const sub = interaction.options.getSubcommand()

  if (sub === 'add') {
    const target = interaction.options.getUser('user', true)
    const text = interaction.options.getString('text', true).trim()
    if (!text) {
      await interaction.reply({ embeds: [embed.error('Empty Note', 'Write something to attach.')], flags: MessageFlags.Ephemeral })
      return
    }
    const id = addModNote({
      guild_id: guild.id,
      user_id: target.id,
      author_id: interaction.user.id,
      content: text,
      created_at_ms: Date.now(),
    })
    await interaction.reply({
      embeds: [
        embed.success('Note Added').addFields(
          { name: 'User', value: `${target.username} (${target.id})`, inline: true },
          { name: 'Note', value: `#${id}`, inline: true },
        ),
      ],
      flags: MessageFlags.Ephemeral,
    })
    // the note text stays out of the log channel, which not every mod-visible channel is private enough for
    await logModAction(guild.id, 'Mod Note Added', [
      { name: 'User', value: `${target.username} (${target.id})` },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
      { name: 'Note', value: `#${id}`, inline: true },
    ])
    return
  }

  if (sub === 'list') {
    const target = interaction.options.getUser('user', true)
    const total = (countModNotes.get(guild.id, target.id) as { count: number }).count
    const pages = Math.max(1, Math.ceil(total / NOTES_PER_PAGE))
    const page = Math.min(interaction.options.getInteger('page') ?? 1, pages)
    const rows = listModNotes.all(guild.id, target.id, NOTES_PER_PAGE, (page - 1) * NOTES_PER_PAGE) as ModNoteRow[]
    await interaction.reply({
      embeds: [
        embed
          .info(`Mod Notes - ${target.username}`)
          .setDescription(rows.length ? rows.map((n) => formatModNote(n)).join('\n\n') : '*No notes on record.*')
          .addFields(
            { name: 'Total Notes', value: `${total}`, inline: true },
            { name: 'Page', value: `${page}/${pages}`, inline: true },
          )
          .setThumbnail(target.displayAvatarURL()),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'remove') {
    const id = interaction.options.getInteger('id', true)
    const note = getModNote.get(id) as (ModNoteRow & { guild_id: string; user_id: string }) | undefined
    if (!note || note.guild_id !== guild.id) {
      await interaction.reply({ embeds: [embed.error('Note Not Found', `No note #${id} in this server.`)], flags: MessageFlags.Ephemeral })
      return
    }
    if (note.author_id !== interaction.user.id && !actor.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
      await interaction.reply({
        embeds: [embed.error('Not Your Note', 'Only the author, or someone with **Manage Server**, can delete a note.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    deleteModNote.run(id, guild.id)
    await interaction.reply({ embeds: [embed.success('Note Removed', `Note #${id} is gone.`)], flags: MessageFlags.Ephemeral })
    await logModAction(guild.id, 'Mod Note Removed', [
      { name: 'User', value: note.user_id },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
      { name: 'Note', value: `#${id}`, inline: true },
    ])
    return
  }
}
