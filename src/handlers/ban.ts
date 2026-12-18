import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { appealFields } from '../appealoffer.js'
import { botActionError } from '../botcheck.js'
import { executeBan } from '../banexec.js'
import { embed } from '../embed.js'
import { hierarchyError, modActionLimitError } from '../modguards.js'
import { MAX_TEMPBAN_MS, parseDurationUpTo } from '../util.js'

export async function handleBan(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const reason = interaction.options.getString('reason') ?? 'No reason provided.'
  const deleteDays = interaction.options.getInteger('delete_days') ?? 0
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true
  const durationRaw = interaction.options.getString('duration')
  const banMs = durationRaw ? parseDurationUpTo(durationRaw, MAX_TEMPBAN_MS) : null
  const appealWanted = interaction.options.getBoolean('appeal') ?? !durationRaw

  const member = await guild.members.fetch(interaction.user.id)
  if (!member.permissions.has(PermissionsBitField.Flags.BanMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Ban Members** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (durationRaw && !banMs) {
    await interaction.reply({
      embeds: [embed.error('Invalid Duration', 'Use something like 12h, 3d, 2w (max 365d), or leave it empty for a permanent ban.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const banTargetMember = await guild.members.fetch(target.id).catch(() => null)
  const banHierarchyError = banTargetMember ? hierarchyError(member, banTargetMember) : null
  if (banHierarchyError) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', banHierarchyError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const banBotError = await botActionError(guild, banTargetMember, 'ban')
  if (banBotError) {
    await interaction.reply({
      embeds: [embed.error('Cannot Ban', banBotError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const banLimitError = await modActionLimitError(guild, member, 'ban', target.id)
  if (banLimitError) {
    await interaction.reply({ embeds: [embed.error('Rate Limited', banLimitError)], flags: MessageFlags.Ephemeral })
    return
  }

  await interaction.reply({
    embeds: [embed.warning(`Banning ${target.username}...`)],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })

  const result = await executeBan({
    guild,
    target,
    actorId: interaction.user.id,
    actorTag: interaction.user.username,
    reason,
    deleteDays,
    banMs,
    appealWanted,
  })
  if (!result.done) {
    await interaction
      .editReply({ embeds: [embed.error('Ban Failed', 'I may lack permissions or role hierarchy is blocking it.')] })
      .catch((e) => console.error('[ban] could not report the failure:', e))
    return
  }

  const { title, offer, dmSent, expiresStamp, problems } = result
  await interaction
    .editReply({
      embeds: [
        embed
          .success(title)
          .addFields(
            { name: 'User', value: `${target.username} (${target.id})`, inline: true },
            { name: 'Moderator', value: interaction.user.username, inline: true },
            { name: 'Messages Deleted', value: `${deleteDays} day(s)`, inline: true },
            ...(expiresStamp ? [{ name: 'Expires', value: expiresStamp, inline: true }] : []),
            { name: 'Reason', value: reason, inline: false },
            ...appealFields(offer, dmSent),
            ...(problems.length ? [{ name: 'Problems', value: problems.join('\n'), inline: false }] : []),
          )
          .setThumbnail(target.displayAvatarURL()),
      ],
    })
    .catch((err) => console.error('[ban] could not send the result:', err))
}
