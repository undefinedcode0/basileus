import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { client } from '../client.js'
import { type ReactionRoleRow } from '../db.js'
import { embed } from '../embed.js'
import { MAX_REACTION_ROLES_PER_GUILD, MAX_REACTION_ROLES_PER_MESSAGE, emojiKey, parseEmojiInput, parseMessageLink } from '../reactionroles.js'
import { fetchReactionTarget, reactionRoleBlockReason } from '../reactiontargets.js'
import { store } from '../store.js'

const { upsertReactionRole, setReactionRoleExclusive, listReactionRolesForMessage, listReactionRolesForGuild, countReactionRolesForGuild, deleteReactionRole } = store

export async function handleReactionrole(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const invoker = await guild.members.fetch(interaction.user.id)
  if (!invoker.permissions.has(PermissionsBitField.Flags.ManageRoles)) {
    await interaction.reply({
      embeds: [embed.error('Missing Permission', 'You need the **Manage Roles** permission.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const sub = interaction.options.getSubcommand()

  if (sub === 'list') {
    const rows = listReactionRolesForGuild.all(guild.id) as ReactionRoleRow[]
    if (rows.length === 0) {
      await interaction.reply({
        embeds: [embed.info('Reaction Roles', 'No reaction roles are set up in this server.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const lines = rows
      .slice(0, 20)
      .map(
        (r) =>
          `${r.emoji_display} -> <@&${r.role_id}> on [this message](https://discord.com/channels/${r.guild_id}/${r.channel_id}/${r.message_id})${r.exclusive ? ' (exclusive)' : ''}`,
      )
    if (rows.length > lines.length) lines.push(`...and ${rows.length - lines.length} more`)
    await interaction.reply({ embeds: [embed.info('Reaction Roles', lines.join('\n'))], flags: MessageFlags.Ephemeral })
    return
  }

  const ref = parseMessageLink(interaction.options.getString('message', true))
  if (!ref || ref.guildId !== guild.id) {
    await interaction.reply({
      embeds: [embed.error('Invalid Message Link', 'Give a link to a message in this server (right click the message, then Copy Message Link).')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  const parsedEmoji = parseEmojiInput(interaction.options.getString('emoji', true))
  if (!parsedEmoji) {
    await interaction.reply({
      embeds: [embed.error('Invalid Emoji', 'Give one normal emoji, or a custom emoji like <:name:123456789012345678>.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  if (sub === 'remove') {
    const removed = deleteReactionRole.run(guild.id, ref.messageId, parsedEmoji.key).changes > 0
    if (!removed) {
      await interaction.reply({
        embeds: [embed.error('Not Found', 'That emoji does not give a role on that message.')],
        flags: MessageFlags.Ephemeral,
      })
      return
    }
    const target = await fetchReactionTarget(guild, ref)
    if (target && client.user) {
      for (const r of target.message.reactions.cache.values()) {
        if (emojiKey(r.emoji) === parsedEmoji.key) await r.users.remove(client.user.id).catch(() => {})
      }
    }
    await interaction.reply({
      embeds: [embed.success('Reaction Role Removed', 'Members who already have the role keep it.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const picked = interaction.options.getRole('role', true)
  const role = guild.roles.cache.get(picked.id) ?? (await guild.roles.fetch(picked.id).catch(() => null))
  if (!role) {
    await interaction.reply({ embeds: [embed.error('Role Not Found', 'I could not find that role.')], flags: MessageFlags.Ephemeral })
    return
  }
  const blocked = reactionRoleBlockReason(guild, role)
  if (blocked) {
    await interaction.reply({ embeds: [embed.error('Cannot Use That Role', blocked)], flags: MessageFlags.Ephemeral })
    return
  }
  if (guild.ownerId !== invoker.id && invoker.roles.highest.comparePositionTo(role) <= 0) {
    await interaction.reply({
      embeds: [embed.error('Role Too High', 'You can only hand out roles below your own highest role.')],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  const onMessage = listReactionRolesForMessage.all(ref.messageId) as ReactionRoleRow[]
  const replacing = onMessage.some((r) => r.emoji_key === parsedEmoji.key)
  if (!replacing && onMessage.length >= MAX_REACTION_ROLES_PER_MESSAGE) {
    await interaction.reply({
      embeds: [embed.error('Too Many', `A message can have at most ${MAX_REACTION_ROLES_PER_MESSAGE} reaction roles.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }
  if (!replacing && (countReactionRolesForGuild.get(guild.id) as { n: number }).n >= MAX_REACTION_ROLES_PER_GUILD) {
    await interaction.reply({
      embeds: [embed.error('Too Many', `A server can have at most ${MAX_REACTION_ROLES_PER_GUILD} reaction roles.`)],
      flags: MessageFlags.Ephemeral,
    })
    return
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  const target = await fetchReactionTarget(guild, ref)
  const seen = target?.channel.permissionsFor(invoker)?.has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ReadMessageHistory])
  if (!target || !seen) {
    await interaction.editReply({
      embeds: [embed.error('Message Not Found', 'I could not read that message. Check the link, and that we can both see the channel and its history.')],
    })
    return
  }
  const can = target.channel.permissionsFor(guild.members.me!)
  if (!can?.has([PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.ReadMessageHistory, PermissionsBitField.Flags.AddReactions])) {
    await interaction.editReply({
      embeds: [embed.error('Missing Bot Permission', 'I need **View Channel**, **Read Message History** and **Add Reactions** in that channel.')],
    })
    return
  }

  try {
    await target.message.react(parsedEmoji.react)
  } catch {
    await interaction.editReply({
      embeds: [embed.error('Emoji Rejected', 'Discord would not let me react with that emoji. A custom emoji has to be from a server I am in.')],
    })
    return
  }

  const exclusive = interaction.options.getBoolean('exclusive')
  const exclusiveValue = exclusive === null ? (onMessage[0]?.exclusive ?? 0) : exclusive ? 1 : 0
  upsertReactionRole.run({
    guild_id: guild.id,
    channel_id: ref.channelId,
    message_id: ref.messageId,
    emoji_key: parsedEmoji.key,
    emoji_display: parsedEmoji.react,
    role_id: role.id,
    exclusive: exclusiveValue,
    created_by: interaction.user.id,
    created_at_ms: Date.now(),
  })
  setReactionRoleExclusive.run(exclusiveValue, ref.messageId)

  await interaction.editReply({
    embeds: [
      embed.success('Reaction Role Added', `${parsedEmoji.react} on that message now gives <@&${role.id}>${exclusiveValue ? ' (only one role from this message at a time)' : ''}.`),
    ],
  })
}
