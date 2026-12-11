import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { store } from '../store.js'

const {
  countWarns,
  listWarns,
} = store

export async function handleWarnings(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const limit = interaction.options.getInteger('limit') ?? 10
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const member = await guild.members.fetch(interaction.user.id)
  if (!member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const total = (countWarns.get(guild.id, target.id) as any).count as number
  const rows = listWarns.all(guild.id, target.id, limit) as Array<{
    id: number
    moderator_id: string
    reason: string | null
    created_at_ms: number
  }>

  const description =
    rows.length === 0
      ? '*No warnings on record.*'
      : rows
          .map(
            (w) =>
              `**#${w.id}** | <@${w.moderator_id}> | <t:${Math.floor(w.created_at_ms / 1000)}:f>\n${w.reason ?? 'No reason'}`,
          )
          .join('\n\n')

  await interaction.reply({
    embeds: [
      embed
        .info(`Warnings - ${target.username}`)
        .setDescription(description)
        .addFields({ name: 'Total Warnings', value: `${total}`, inline: true })
        .setThumbnail(target.displayAvatarURL()),
    ],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })
}
