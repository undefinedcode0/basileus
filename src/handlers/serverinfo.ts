import {
  ChannelType,
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
} from 'discord.js'
import { embed } from '../embed.js'

export async function handleServerinfo(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  // unlike the other commands here, this one defaults to PUBLIC (false) - it was
  // always public before this option existed, and server info isn't sensitive
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? false
  await interaction.deferReply({ flags: ephemeral ? MessageFlags.Ephemeral : undefined })
  const [owner, channels] = await Promise.all([guild.fetchOwner().catch(() => null), guild.channels.fetch()])

  const countType = (...types: ChannelType[]) => channels.filter((c) => c && types.includes(c.type)).size
  const created = Math.floor(guild.createdTimestamp / 1000)

  const e = embed
    .info(`Server Info - ${guild.name}`)
    .addFields(
      { name: 'ID', value: guild.id, inline: true },
      { name: 'Owner', value: owner ? `<@${owner.id}>` : `<@${guild.ownerId}>`, inline: true },
      { name: 'Members', value: `${guild.memberCount}`, inline: true },
      { name: 'Created', value: `<t:${created}:F> (<t:${created}:R>)` },
      {
        name: 'Channels',
        value:
          `${countType(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)} text | ` +
          `${countType(ChannelType.GuildVoice, ChannelType.GuildStageVoice)} voice | ` +
          `${countType(ChannelType.GuildCategory)} categories`,
      },
      { name: 'Roles', value: `${Math.max(0, guild.roles.cache.size - 1)}`, inline: true },
      { name: 'Boost tier', value: `${guild.premiumTier} (${guild.premiumSubscriptionCount ?? 0} boosts)`, inline: true },
    )

  const icon = guild.iconURL({ size: 512 })
  if (icon) e.setThumbnail(icon)

  await interaction.editReply({ embeds: [e] })
}
