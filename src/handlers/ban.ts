import {
  type ChatInputCommandInteraction,
  Colors,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { type AppealOffer, appealFields, appealOfferText, createAppealOffer } from '../appealoffer.js'
import { botActionError } from '../botcheck.js'
import { embed } from '../embed.js'
import { hierarchyError, modActionLimitError, modActionLimiter } from '../modguards.js'
import { logModAction } from '../modlog.js'
import { MAX_TEMPBAN_MS, MOD_ACTION_DM, formatDuration, parseDurationUpTo } from '../util.js'
import { store } from '../store.js'

const { setAppealCase, deleteAppeal, scheduleAction, cancelScheduledActions, createModCase } = store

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
  const expiresAt = banMs ? Date.now() + banMs : null
  const expiresStamp = expiresAt ? `<t:${Math.floor(expiresAt / 1000)}:F>` : null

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

  let offer: AppealOffer = { state: 'off' }
  let dmSent = false
  try {
    // same reasoning as kick: DM before the ban, while the relationship
    // that lets the bot open a DM channel still exists. Best-effort.
    offer = await createAppealOffer(
      { guildId: guild.id, userId: target.id, action: 'ban', reason, moderatorId: interaction.user.id },
      appealWanted,
    )
    dmSent = await target
      .send(MOD_ACTION_DM(guild.name, 'banned', reason) + (expiresStamp ? `\n\nThis ban expires ${expiresStamp}.` : '') + appealOfferText(offer))
      .then(() => true)
      .catch(() => false)
    await guild.members.ban(target.id, {
      reason,
      deleteMessageSeconds: deleteDays * 24 * 60 * 60,
    })
  } catch (err) {
    console.error(`[ban] could not ban ${target.id} in ${guild.id}:`, err)
    if (offer.state === 'offered') deleteAppeal.run(offer.id)
    modActionLimiter.release(`${guild.id}:${member.id}`)
    await interaction
      .editReply({ embeds: [embed.error('Ban Failed', 'I may lack permissions or role hierarchy is blocking it.')] })
      .catch((e) => console.error('[ban] could not report the failure:', e))
    return
  }

  // the ban is done from here on, so nothing below may report it as failed
  const problems: string[] = []
  try {
    if (expiresAt) {
      scheduleAction({ guild_id: guild.id, user_id: target.id, action: 'unban', execute_at_ms: expiresAt })
    } else {
      cancelScheduledActions(guild.id, target.id, 'unban')
    }
  } catch (err) {
    console.error(`[ban] ${target.id} banned in ${guild.id} but the unban schedule failed:`, err)
    problems.push(expiresAt ? 'The unban could not be scheduled, so this ban will not expire on its own.' : 'Pending unbans for this user could not be cleared.')
  }

  let caseNumber: ReturnType<typeof createModCase> | null = null
  try {
    caseNumber = createModCase({
      guild_id: guild.id,
      action_type: 'ban',
      target_id: target.id,
      target_tag: target.username,
      moderator_id: interaction.user.id,
      moderator_tag: interaction.user.username,
      reason: banMs ? `[Tempban ${formatDuration(banMs)}] ${reason}` : reason,
      created_at_ms: Date.now(),
    })
  } catch (err) {
    console.error(`[ban] ${target.id} banned in ${guild.id} but the case was not saved:`, err)
    problems.push('The case could not be saved.')
  }
  if (caseNumber !== null && offer.state === 'offered') {
    try {
      setAppealCase.run(caseNumber, offer.id)
    } catch (err) {
      console.error(`[ban] appeal ${offer.id} was not linked to case ${caseNumber}:`, err)
      problems.push('The appeal could not be linked to the case.')
    }
  }

  const title = caseNumber !== null ? `User Banned - Case #${caseNumber}` : 'User Banned'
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
  await logModAction(guild.id, title, [
    { name: 'User', value: `${target.username} (${target.id})` },
    ...(expiresStamp ? [{ name: 'Expires', value: expiresStamp }] : []),
    { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
    { name: 'Reason', value: reason },
    ...(problems.length ? [{ name: 'Problems', value: problems.join('\n') }] : []),
  ], Colors.Red).catch((err) => console.error('[ban] could not write the mod log:', err))
}
