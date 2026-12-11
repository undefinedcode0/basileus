import {
  type ChatInputCommandInteraction,
  Colors,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { botActionError } from '../botcheck.js'
import { embed } from '../embed.js'
import { hierarchyError, modActionLimitError, modActionLimiter } from '../modguards.js'
import { logModAction } from '../modlog.js'
import { MOD_ACTION_DM } from '../util.js'
import { store } from '../store.js'

const { createModCase } = store

export async function handleKick(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const reason = interaction.options.getString('reason') ?? 'No reason provided.'
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const member = await guild.members.fetch(interaction.user.id)
  if (!member.permissions.has(PermissionsBitField.Flags.KickMembers)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Kick Members** permission.')],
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

  const kickHierarchyError = hierarchyError(member, targetMember)
  if (kickHierarchyError) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', kickHierarchyError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const kickBotError = await botActionError(guild, targetMember, 'kick')
  if (kickBotError) {
    await interaction.reply({
      embeds: [embed.error('Cannot Kick', kickBotError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const kickLimitError = await modActionLimitError(guild, member, 'kick', target.id)
  if (kickLimitError) {
    await interaction.reply({ embeds: [embed.error('Rate Limited', kickLimitError)], flags: MessageFlags.Ephemeral })
    return
  }

  await interaction.reply({
    embeds: [embed.warning(`Kicking ${target.username}...`)],
    flags: ephemeral ? MessageFlags.Ephemeral : undefined,
  })

  try {
    // DM before the kick, not after - once removed, Discord may no longer let
    // the bot open a DM channel (the "allow DMs from server members" check
    // relies on an existing relationship), so this is the best chance of
    // actually reaching them. Best-effort: never block the kick on this.
    await target.send(MOD_ACTION_DM(guild.name, 'kicked', reason)).catch(() => {})
    await targetMember.kick(reason)
  } catch (err) {
    console.error(`[kick] could not kick ${target.id} in ${guild.id}:`, err)
    modActionLimiter.release(`${guild.id}:${member.id}`)
    await interaction
      .editReply({ embeds: [embed.error('Kick Failed', 'I may lack permissions or role hierarchy is blocking it.')] })
      .catch((e) => console.error('[kick] could not report the failure:', e))
    return
  }

  // the kick is done from here on, so nothing below may report it as failed
  let caseNumber: ReturnType<typeof createModCase> | null = null
  try {
    caseNumber = createModCase({
      guild_id: guild.id,
      action_type: 'kick',
      target_id: target.id,
      target_tag: target.username,
      moderator_id: interaction.user.id,
      moderator_tag: interaction.user.username,
      reason,
      created_at_ms: Date.now(),
    })
  } catch (err) {
    console.error(`[kick] ${target.id} kicked in ${guild.id} but the case was not saved:`, err)
  }

  const title = caseNumber !== null ? `User Kicked - Case #${caseNumber}` : 'User Kicked'
  await interaction
    .editReply({
      embeds: [
        embed
          .success(title)
          .addFields(
            { name: 'User', value: `${target.username} (${target.id})`, inline: true },
            { name: 'Moderator', value: interaction.user.username, inline: true },
            { name: 'Reason', value: reason, inline: false },
            ...(caseNumber === null ? [{ name: 'Problems', value: 'The case could not be saved.', inline: false }] : []),
          )
          .setThumbnail(target.displayAvatarURL()),
      ],
    })
    .catch((err) => console.error('[kick] could not send the result:', err))
  await logModAction(guild.id, title, [
    { name: 'User', value: `${target.username} (${target.id})` },
    { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
    { name: 'Reason', value: reason },
    ...(caseNumber === null ? [{ name: 'Problems', value: 'The case could not be saved.' }] : []),
  ], Colors.Red).catch((err) => console.error('[kick] could not write the mod log:', err))
}
