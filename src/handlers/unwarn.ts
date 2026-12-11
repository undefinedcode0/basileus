import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { logModAction } from '../modlog.js'
import { clip } from '../util.js'
import { store } from '../store.js'

const {
  deleteWarn,
  getWarn,
} = store

export async function handleUnwarn(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const id = interaction.options.getInteger('id', true)
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const member = await guild.members.fetch(interaction.user.id)
  if (!member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const existing = getWarn.get(id, guild.id) as { user_id: string } | undefined
  if (existing?.user_id === interaction.user.id) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', 'You cannot remove your own warnings. Ask another moderator.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const removed = deleteWarn.get(interaction.user.id, Date.now(), id, guild.id) as
    | { user_id: string; moderator_id: string; reason: string | null; created_at_ms: number }
    | undefined
  if (!removed) {
    await interaction.reply({
      embeds: [embed.error('Warning Not Found', `No warning with ID **#${id}** exists in this server. Use \`/warnings\` to find the right ID.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const fields = [
    { name: 'Warning', value: `#${id}`, inline: true },
    { name: 'User', value: `<@${removed.user_id}> (${removed.user_id})`, inline: true },
    { name: 'Issued by', value: `<@${removed.moderator_id}>`, inline: true },
    { name: 'Issued', value: `<t:${Math.floor(removed.created_at_ms / 1000)}:f>`, inline: true },
    { name: 'Reason', value: clip(removed.reason ?? 'No reason', 1000), inline: false },
  ]
  await interaction.reply({
    embeds: [embed.success('Warning Removed').addFields(...fields)],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })
  await logModAction(guild.id, 'Warning Removed', [
    ...fields,
    { name: 'Removed by', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
  ])
}
