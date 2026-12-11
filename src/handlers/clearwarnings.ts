import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { logModAction } from '../modlog.js'
import { store } from '../store.js'

const {
  clearWarns,
  countWarns,
} = store

export async function handleClearwarnings(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const member = await guild.members.fetch(interaction.user.id)
  if (!member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (target.id === interaction.user.id) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', 'You cannot clear your own warnings. Ask another moderator.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const before = (countWarns.get(guild.id, target.id) as any).count as number
  clearWarns.run(interaction.user.id, Date.now(), guild.id, target.id)

  await interaction.reply({
    embeds: [
      embed
        .success('Warnings Cleared')
        .addFields(
          { name: 'User', value: `${target.username} (${target.id})`, inline: true },
          { name: 'Cleared', value: `${before} warning(s)`, inline: true },
        )
        .setThumbnail(target.displayAvatarURL()),
    ],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })
  await logModAction(guild.id, 'Warnings Cleared', [
    { name: 'User', value: `${target.username} (${target.id})` },
    { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
    { name: 'Cleared', value: `${before} warning(s)`, inline: true },
  ])
}
