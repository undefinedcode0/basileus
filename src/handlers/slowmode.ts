import {
  type ChatInputCommandInteraction,
  type Guild,
  type GuildBasedChannel,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { logModAction } from '../modlog.js'
import { formatDuration } from '../util.js'

export async function handleSlowmode(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const seconds = interaction.options.getInteger('seconds', true)
  const targetChannel = interaction.options.getChannel('channel') ?? interaction.channel
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const actor = await guild.members.fetch(interaction.user.id)

  if (!targetChannel || !('setRateLimitPerUser' in targetChannel)) {
    await interaction.reply({
      embeds: [embed.error('Invalid Channel', 'That channel does not support slowmode.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (!actor.permissionsIn(targetChannel as GuildBasedChannel).has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageChannels])) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need **View Channel** and **Manage Channels** in that channel.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  try {
    await (targetChannel as any).setRateLimitPerUser(seconds, `Slowmode set by ${interaction.user.username}`)
    await interaction.reply({
      embeds: [
        embed.success(
          seconds === 0 ? 'Slowmode Off' : 'Slowmode Set',
          `<#${targetChannel.id}>: ${seconds === 0 ? 'disabled' : formatDuration(seconds * 1000)} between messages.`,
        ),
      ],
      flags: ephemeral ? MessageFlags.Ephemeral : undefined,
    })
    await logModAction(guild.id, seconds === 0 ? 'Slowmode Disabled' : 'Slowmode Set', [
      { name: 'Channel', value: `<#${targetChannel.id}>`, inline: true },
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
      { name: 'Delay', value: seconds === 0 ? 'off' : formatDuration(seconds * 1000), inline: true },
    ])
  } catch (err) {
    console.error(`[slowmode] could not set slowmode in ${targetChannel.id}:`, err)
    await interaction.reply({
      embeds: [embed.error('Slowmode Failed', 'I probably lack **Manage Channels** in that channel.')],
      flags: MessageFlags.Ephemeral,
    })
  }
}
