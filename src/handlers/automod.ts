import {
  type ChatInputCommandInteraction,
  Colors,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { MOD_ACTION_WINDOW_MS } from '../actionlimit.js'
import { AUTOMOD_FEATURE_LABELS, describeExemptions, isAutomodFeature } from '../automod.js'
import { embed } from '../embed.js'
import { describeLinkFilter } from '../linklists.js'
import { formatDuration } from '../util.js'
import { store } from '../store.js'

const { getAutomodExemptions, addAutomodExemption, removeAutomodExemption, getGuildSettings, updateGuildSettings } = store

export async function handleAutomod(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const actor = await guild.members.fetch(interaction.user.id)
  if (!actor.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Manage Server** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const sub = interaction.options.getSubcommand()

  const statusEmbed = (title: string) => {
    const s = getGuildSettings(guild.id)
    return embed.success(title).addFields(
      { name: 'Invite filter', value: s.invite_filter_enabled ? 'on' : 'off', inline: true },
      { name: 'Ad filter', value: s.ad_filter_enabled ? 'on' : 'off', inline: true },
      { name: 'Mention limit', value: s.mention_limit ? `${s.mention_limit} per message` : 'off', inline: true },
      { name: 'Spam guard', value: s.spam_filter_enabled ? 'on' : 'off', inline: true },
      { name: 'Link filter', value: describeLinkFilter(s) },
      {
        name: 'Mod action limit',
        value: s.mod_action_limit ? `${s.mod_action_limit} bans/kicks per moderator per ${formatDuration(MOD_ACTION_WINDOW_MS)}` : 'off',
        inline: true,
      },
      {
        name: 'Join gate',
        value: s.join_gate_enabled
          ? `on: accounts under ${s.join_gate_min_age_days}d, ${s.join_gate_burst}+ in ${s.join_gate_window_seconds}s, action ${s.join_gate_action}`
          : 'off',
      },
      {
        name: 'Raid response',
        value: s.raid_response_mode === 'off'
          ? 'off'
          : `${s.raid_response_mode} for ${s.raid_response_minutes}m${s.raid_response_mode === 'slowmode' ? ` at ${s.raid_slowmode_seconds}s` : ''}`,
      },
      { name: 'Exempt channels', value: describeExemptions(getAutomodExemptions(guild.id)) },
    )
  }

  if (sub === 'status') {
    await interaction.reply({ embeds: [statusEmbed('Automod Status').setColor(Colors.Blurple)], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'exempt' || sub === 'unexempt') {
    const feature = interaction.options.getString('feature', true)
    const channel = interaction.options.getChannel('channel', true)
    if (!isAutomodFeature(feature)) return
    const label = AUTOMOD_FEATURE_LABELS[feature]
    if (sub === 'exempt') {
      const added = addAutomodExemption(guild.id, feature, channel.id)
      await interaction.reply({
        embeds: [
          added
            ? embed.success('Channel Exempted', `The ${label} will no longer act in <#${channel.id}>, or in threads inside it.`)
            : embed.info('Already Exempt', `<#${channel.id}> is already exempt from the ${label}.`),
        ],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const removed = removeAutomodExemption(guild.id, feature, channel.id)
    await interaction.reply({
      embeds: [
        removed
          ? embed.success('Exemption Removed', `The ${label} acts in <#${channel.id}> again.`)
          : embed.info('Not Exempt', `<#${channel.id}> was not exempt from the ${label}.`),
      ],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'invites') {
    const enabled = interaction.options.getBoolean('enabled', true)
    updateGuildSettings(guild.id, { invite_filter_enabled: enabled ? 1 : 0 })
    await interaction.reply({ embeds: [statusEmbed('Invite Filter Updated')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'ads') {
    const enabled = interaction.options.getBoolean('enabled', true)
    updateGuildSettings(guild.id, { ad_filter_enabled: enabled ? 1 : 0 })
    await interaction.reply({ embeds: [statusEmbed('Ad Filter Updated')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'mentions') {
    const limit = interaction.options.getInteger('limit', true)
    updateGuildSettings(guild.id, { mention_limit: limit })
    await interaction.reply({ embeds: [statusEmbed('Mention Guard Updated')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'spam') {
    const enabled = interaction.options.getBoolean('enabled', true)
    updateGuildSettings(guild.id, { spam_filter_enabled: enabled ? 1 : 0 })
    await interaction.reply({ embeds: [statusEmbed('Spam Guard Updated')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'modlimit') {
    if (actor.id !== guild.ownerId) {
      await interaction.reply({
        embeds: [embed.error('Owner Only', 'Only the server owner can change the mod action limit.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const limit = interaction.options.getInteger('limit', true)
    updateGuildSettings(guild.id, { mod_action_limit: limit })
    await interaction.reply({ embeds: [statusEmbed('Mod Action Limit Updated')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'joingate') {
    const enabled = interaction.options.getBoolean('enabled', true)
    const minAge = interaction.options.getInteger('min_age_days')
    const burst = interaction.options.getInteger('burst')
    const windowSeconds = interaction.options.getInteger('window_seconds')
    const action = interaction.options.getString('action') as 'alert' | 'kick' | null
    updateGuildSettings(guild.id, {
      join_gate_enabled: enabled ? 1 : 0,
      ...(minAge !== null ? { join_gate_min_age_days: minAge } : {}),
      ...(burst !== null ? { join_gate_burst: burst } : {}),
      ...(windowSeconds !== null ? { join_gate_window_seconds: windowSeconds } : {}),
      ...(action !== null ? { join_gate_action: action } : {}),
    })
    await interaction.reply({ embeds: [statusEmbed('Join Gate Updated')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'raidresponse') {
    const mode = interaction.options.getString('mode', true) as 'off' | 'slowmode' | 'lock'
    const minutes = interaction.options.getInteger('minutes')
    const slowmodeSeconds = interaction.options.getInteger('slowmode_seconds')
    updateGuildSettings(guild.id, {
      raid_response_mode: mode,
      ...(minutes !== null ? { raid_response_minutes: minutes } : {}),
      ...(slowmodeSeconds !== null ? { raid_slowmode_seconds: slowmodeSeconds } : {}),
    })
    const updated = statusEmbed('Raid Response Updated')
    if (mode !== 'off' && !getGuildSettings(guild.id).join_gate_enabled) {
      updated.setDescription('The join gate is off, so nothing will trigger this yet. Turn it on with `/automod joingate`.')
    }
    await interaction.reply({ embeds: [updated], flags: MessageFlags.Ephemeral })
    return
  }
}
