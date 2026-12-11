import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  type ButtonInteraction,
  ButtonStyle,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from './embed.js'
import { store } from './store.js'

const { getPurgeTranscript } = store

export const PURGE_TRANSCRIPT_PREFIX = 'purgelog:'

export const purgeTranscriptRow = (id: number) =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`${PURGE_TRANSCRIPT_PREFIX}${id}`)
      .setLabel('View Transcript')
      .setStyle(ButtonStyle.Secondary),
  )

export function transcriptFileNames(channelId: string, createdAtMs: number, count: number): string[] {
  const base = `purge-${channelId}-${new Date(createdAtMs).toISOString().slice(0, 19).replace(/:/g, '-')}Z`
  return Array.from({ length: count }, (_, i) => (count > 1 ? `${base}-part${i + 1}.txt` : `${base}.txt`))
}

export async function handlePurgeTranscriptButton(interaction: ButtonInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const deny = (title: string, text: string) => interaction.editReply({ embeds: [embed.error(title, text)] })

  const guild = interaction.guild
  const saved = getPurgeTranscript(Number(interaction.customId.slice(PURGE_TRANSCRIPT_PREFIX.length)))
  if (!guild || !saved || saved.guild_id !== guild.id) {
    await deny('Not Found', 'That transcript no longer exists.')
    return
  }

  const member = await guild.members.fetch(interaction.user.id)
  const channel = await guild.channels.fetch(saved.channel_id).catch(() => null)
  const allowed = channel
    ? channel.permissionsFor(member).has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageMessages])
    : member.permissions.has(PermissionsBitField.Flags.ManageGuild)
  if (!allowed) {
    await deny(
      'Missing Permission',
      channel
        ? `You need **View Channel** and **Manage Messages** in <#${saved.channel_id}>.`
        : 'That channel is gone or hidden from me, so you need **Manage Server**.',
    )
    return
  }

  const names = transcriptFileNames(saved.channel_id, saved.created_at_ms, saved.parts.length)
  const files = saved.parts.map((text, i) => new AttachmentBuilder(Buffer.from(text, 'utf8'), { name: names[i] }))
  const info = embed
    .info('Purge Transcript')
    .addFields(
      { name: 'Channel', value: `<#${saved.channel_id}>`, inline: true },
      { name: 'Messages', value: `${saved.message_count}`, inline: true },
    )
    .stampAt(saved.created_at_ms)

  await interaction.editReply({ embeds: [info], files: files.slice(0, 1) })
  for (const file of files.slice(1)) {
    await interaction.followUp({ files: [file], flags: MessageFlags.Ephemeral })
  }
}
