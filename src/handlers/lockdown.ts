import {
  type ChatInputCommandInteraction,
  type Guild,
  type GuildBasedChannel,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { setChannelLockdown } from '../lockdown.js'
import { logModAction } from '../modlog.js'

export async function handleLockdown(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const mode = interaction.options.getString('mode', true)   // on/off
  const scope = interaction.options.getString('scope', true) // channel/server
  const reason = interaction.options.getString('reason') ?? 'No reason provided.'
  const enable = mode === 'on'
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const actor = await guild.members.fetch(interaction.user.id)

  if (scope === 'server') {
    if (
      !actor.permissions.has(PermissionsBitField.Flags.ManageGuild) &&
      !actor.permissions.has(PermissionsBitField.Flags.Administrator)
    ) {
      await interaction.reply({
        embeds: [embed.error('Missing Permission', 'You need **Manage Server** (or Administrator) for a server lockdown.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    await interaction.reply({
      embeds: [embed.warning(enable ? 'Enabling Server Lockdown...' : 'Disabling Server Lockdown...')],
      flags: ephemeral ? MessageFlags.Ephemeral : undefined,
    })

    const channels = await guild.channels.fetch()
    let changed = 0
    let skipped = 0

    for (const [, ch] of channels) {
      if (!ch) continue
      try {
        const res = await setChannelLockdown(guild.id, ch, enable)
        if (res.skipped) skipped++
        else if (res.changed) changed++
      } catch {
        skipped++
      }
      // Avoid hammering Discord's rate limiter across many channels
      await new Promise(r => setTimeout(r, 300))
    }

    await interaction.editReply({
      embeds: [
        (enable ? embed.success('Server Lockdown - ON') : embed.info('Server Lockdown - OFF'))
          .addFields(
            { name: 'Channels Changed', value: `${changed}`, inline: true },
            { name: 'Skipped / Failed', value: `${skipped}`, inline: true },
            { name: 'Reason', value: reason, inline: false },
          ),
      ],
    })
    await logModAction(guild.id, `Server Lockdown ${enable ? 'Enabled' : 'Disabled'}`, [
      { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
      { name: 'Channels changed', value: `${changed}`, inline: true },
      { name: 'Reason', value: reason },
    ])
    return
  }

  // channel scope
  const channelOpt = interaction.options.getChannel('channel')
  const targetChannel = channelOpt ?? interaction.channel

  if (!targetChannel || !('permissionOverwrites' in targetChannel)) {
    await interaction.reply({
      embeds: [embed.error('Invalid Channel', 'Please pick a real guild channel.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (!actor.permissionsIn(targetChannel as GuildBasedChannel).has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ManageChannels])) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need **View Channel** and **Manage Channels** in that channel for a channel lockdown.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  await interaction.reply({
    embeds: [embed.warning(enable ? `Locking down <#${targetChannel.id}>...` : `Lifting lockdown on <#${targetChannel.id}>...`)],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })

  try {
    const res = await setChannelLockdown(guild.id, targetChannel as any, enable)
    if (res.skipped) {
      await interaction.editReply({
        embeds: [embed.warning('Channel Skipped', 'This channel type is not supported for lockdown.')],
      })
    } else {
      await interaction.editReply({
        embeds: [
          (enable ? embed.success('Channel Locked') : embed.info('Channel Unlocked'))
            .addFields(
              { name: 'Channel', value: `<#${targetChannel.id}>`, inline: true },
              { name: 'Reason', value: reason, inline: false },
            ),
        ],
      })
      await logModAction(guild.id, `Channel Lockdown ${enable ? 'Enabled' : 'Disabled'}`, [
        { name: 'Channel', value: `<#${targetChannel.id}>`, inline: true },
        { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
        { name: 'Reason', value: reason },
      ])
    }
  } catch (err) {
    console.error(`[lockdown] channel lockdown failed for ${targetChannel.id}:`, err)
    await interaction.editReply({
      embeds: [embed.error('Lockdown Failed', 'I probably lack **Manage Channels** or my role is below a relevant role.')],
    })
  }
}
