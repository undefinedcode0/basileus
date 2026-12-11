import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { hierarchyError } from '../modguards.js'
import { logModAction } from '../modlog.js'
import { MOD_ACTION_DM } from '../util.js'
import { store } from '../store.js'

const {
  insertWarn,
} = store

export async function handleWarn(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const target = interaction.options.getUser('user', true)
  const reason = interaction.options.getString('reason') ?? 'No reason provided.'
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true

  const member = await guild.members.fetch(interaction.user.id)
  if (!member.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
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

  const warnHierarchyError = hierarchyError(member, targetMember)
  if (warnHierarchyError) {
    await interaction.reply({
      embeds: [embed.error('Not Allowed', warnHierarchyError)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  insertWarn.run({
    guild_id: guild.id,
    user_id: target.id,
    moderator_id: interaction.user.id,
    reason,
    kind: 'manual',
    created_at_ms: Date.now(),
  })

  // the dm can hang past the three seconds discord gives for a first response, and the warning is already saved
  await interaction.deferReply({ flags: ephemeral ? MessageFlags.Ephemeral : undefined })

  const dmDelivered = await target
    .send(MOD_ACTION_DM(guild.name, 'warned', reason))
    .then(() => true)
    .catch(() => false)

  await interaction.editReply({
    embeds: [
      embed
        .success('User Warned')
        .addFields(
          { name: 'User', value: `${target.username} (${target.id})`, inline: true },
          { name: 'Moderator', value: `${interaction.user.username}`, inline: true },
          { name: 'DM', value: dmDelivered ? 'Delivered' : 'Could not deliver', inline: true },
          { name: 'Reason', value: reason, inline: false },
        )
        .setThumbnail(target.displayAvatarURL()),
    ],
  })
  await logModAction(guild.id, 'User Warned', [
    { name: 'User', value: `${target.username} (${target.id})` },
    { name: 'Moderator', value: `${interaction.user.username} (${interaction.user.id})`, inline: true },
    { name: 'Reason', value: reason },
  ])
}
