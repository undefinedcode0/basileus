import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { hierarchyError } from '../modguards.js'
import { logModAction } from '../modlog.js'
import { parseDuration, formatDuration } from '../util.js'

export async function handleTimeout(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const durationRaw = interaction.options.getString('duration', true)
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

  const ms = parseDuration(durationRaw)
  if (!ms) {
    await interaction.reply({
      embeds: [embed.error('Invalid Duration', 'Use something like 30s, 10m, 2h, 1d, 1w (max 28d).')],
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

  const timeoutHierarchyError = hierarchyError(actor, targetMember)
  if (timeoutHierarchyError) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', timeoutHierarchyError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (!targetMember.moderatable) {
    await interaction.reply({
      embeds: [embed.error('Timeout Failed', 'I cannot timeout that user (role hierarchy, or they are an administrator).')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  try {
    await targetMember.timeout(ms, reason)
    const endsAt = Math.floor((Date.now() + ms) / 1000)
    await interaction.reply({
      embeds: [
        embed
          .success('User Timed Out')
          .addFields(
            { name: 'User', value: `${target.username} (${target.id})`, inline: true },
            { name: 'Duration', value: formatDuration(ms), inline: true },
            { name: 'Ends', value: `<t:${endsAt}:R>`, inline: true },
            { name: 'Reason', value: reason, inline: false },
          )
          .setThumbnail(target.displayAvatarURL()),
      ],
      flags: ephemeral ? MessageFlags.Ephemeral : undefined,
    })
    await logModAction(guild.id, 'User Timed Out', [
      { name: 'User', value: `${target.username} (${target.id})` },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
      { name: 'Duration', value: formatDuration(ms), inline: true },
      { name: 'Reason', value: reason },
    ])
  } catch {
    await interaction.reply({
      embeds: [embed.error('Timeout Failed', 'I may lack **Moderate Members** or role hierarchy is blocking it.')],
      flags: MessageFlags.Ephemeral,
    })
  }
}
