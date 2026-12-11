import {
  type ChatInputCommandInteraction,
  Colors,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { getLogChannel } from '../modlog.js'
import { parseEmojiInput } from '../reactionroles.js'
import { store } from '../store.js'
import { VOTE_BREAKER_MAX, VOTE_COOLDOWN_MS, VOTE_MESSAGE_MAX_AGE_MS, VOTE_RATIO, resolveVoteEmojis } from '../votemute.js'
import { formatDuration } from '../util.js'

const { getGuildSettings, updateGuildSettings, getAutomodExemptions } = store

export async function handleVotemute(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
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
    const emojis = resolveVoteEmojis(s)
    const customMissing = [emojis.red, emojis.green].filter((e) => e.custom && !guild.emojis.cache.has(e.key))
    const exempt = (getAutomodExemptions(guild.id).votemute ?? []).map((id) => `<#${id}>`).join(' ')
    const e = embed.success(title).addFields(
      { name: 'Enabled', value: s.votemute_enabled ? 'yes' : 'no', inline: true },
      { name: 'Votes needed', value: `${s.votemute_threshold}`, inline: true },
      { name: 'Mute length', value: formatDuration(s.votemute_minutes * 60_000), inline: true },
      { name: 'Mute emoji', value: emojis.red.react, inline: true },
      { name: 'Keep emoji', value: emojis.green.react, inline: true },
      {
        name: 'Voter must be in the server for',
        value: s.votemute_min_member_hours ? formatDuration(s.votemute_min_member_hours * 3_600_000) : 'no minimum',
        inline: true,
      },
      {
        name: 'Rules',
        value:
          `A message needs ${s.votemute_threshold} mute votes and at least ${VOTE_RATIO} mute votes for every keep vote. ` +
          `Only messages from the last ${formatDuration(VOTE_MESSAGE_MAX_AGE_MS)} count. ` +
          `Staff, bots and anyone above me can't be muted, and nobody can be muted again within ${formatDuration(VOTE_COOLDOWN_MS)}. ` +
          `More than ${VOTE_BREAKER_MAX} vote mutes in an hour pauses it and alerts the moderators.`,
      },
      { name: 'Exempt channels', value: exempt || '*none*' },
    )
    if (customMissing.length) {
      e.addFields({
        name: 'Check this',
        value: `${customMissing.map((c) => c.react).join(' ')} isn't in this server's emoji list. That's fine if members can use it from another server, otherwise nobody can vote with it.`,
      })
    }
    return e
  }

  if (sub === 'status') {
    await interaction.reply({ embeds: [statusEmbed('Vote Mute Status').setColor(Colors.Blurple)], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'disable') {
    updateGuildSettings(guild.id, { votemute_enabled: 0 })
    await interaction.reply({ embeds: [statusEmbed('Vote Mute Disabled')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'enable') {
    if (!guild.members.me?.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
      await interaction.reply({
        embeds: [embed.error('Missing Bot Permission', 'I need the **Moderate Members** permission to time people out.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    if (!(await getLogChannel(guild.id))) {
      await interaction.reply({
        embeds: [embed.error('No Log Channel', 'Every vote mute is posted to the moderation log for review, so set one first with `/config setlogchannel`.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    updateGuildSettings(guild.id, { votemute_enabled: 1 })
    await interaction.reply({ embeds: [statusEmbed('Vote Mute Enabled')], flags: MessageFlags.Ephemeral })
    return
  }

  if (sub === 'config') {
    const votes = interaction.options.getInteger('votes')
    const minutes = interaction.options.getInteger('minutes')
    const minMemberHours = interaction.options.getInteger('min_member_hours')
    const muteInput = interaction.options.getString('mute_emoji')
    const keepInput = interaction.options.getString('keep_emoji')

    const mute = muteInput === null ? null : parseEmojiInput(muteInput)
    const keep = keepInput === null ? null : parseEmojiInput(keepInput)
    if ((muteInput !== null && !mute) || (keepInput !== null && !keep)) {
      await interaction.reply({
        embeds: [embed.error('Invalid Emoji', 'Give one normal emoji, or a custom emoji like <:name:123456789012345678>.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    const before = resolveVoteEmojis(getGuildSettings(guild.id))
    if ((mute?.key ?? before.red.key) === (keep?.key ?? before.green.key)) {
      await interaction.reply({
        embeds: [embed.error('Same Emoji', 'The mute vote and the keep vote need different emojis.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    updateGuildSettings(guild.id, {
      ...(votes !== null ? { votemute_threshold: votes } : {}),
      ...(minutes !== null ? { votemute_minutes: minutes } : {}),
      ...(minMemberHours !== null ? { votemute_min_member_hours: minMemberHours } : {}),
      ...(mute ? { votemute_red_emoji: mute.react } : {}),
      ...(keep ? { votemute_green_emoji: keep.react } : {}),
    })
    await interaction.reply({ embeds: [statusEmbed('Vote Mute Updated')], flags: MessageFlags.Ephemeral })
    return
  }
}
