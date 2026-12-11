import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { hierarchyError } from '../modguards.js'
import { logModAction } from '../modlog.js'

export async function handleUntimeout(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const reason = interaction.options.getString('reason') ?? 'No reason provided.'
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const actor = await guild.members.fetch(interaction.user.id)
  if (!actor.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Moderate Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const targetMember = await guild.members.fetch(target.id).catch(() => null)
  if (!targetMember) {
    await interaction.reply({
      embeds: [embed.error('Not Found', 'That user is not in this server.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const untimeoutHierarchyError = hierarchyError(actor, targetMember)
  if (untimeoutHierarchyError) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', untimeoutHierarchyError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (!targetMember.isCommunicationDisabled()) {
    await interaction.reply({
      embeds: [embed.info('Not Timed Out', `${target.username} does not have an active timeout.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  try {
    await targetMember.timeout(null, reason)
    await interaction.reply({
      embeds: [
        embed
          .success('Timeout Removed')
          .addFields(
            { name: 'User', value: `${target.username} (${target.id})`, inline: true },
            { name: 'Reason', value: reason, inline: false },
          ),
      ],
      flags: ephemeral ? MessageFlags.Ephemeral : undefined,
    })
    await logModAction(guild.id, 'Timeout Removed', [
      { name: 'User', value: `${target.username} (${target.id})` },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
      { name: 'Reason', value: reason },
    ])
  } catch (err) {
    console.error(`[untimeout] could not remove the timeout of ${target.id} in ${guild.id}:`, err)
    await interaction.reply({
      embeds: [embed.error('Failed', 'I may lack **Moderate Members** or role hierarchy is blocking it.')],
      flags: MessageFlags.Ephemeral,
    })
  }
}
