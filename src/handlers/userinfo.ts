import {
  type ChatInputCommandInteraction,
  type Guild,
  MessageFlags,
  PermissionsBitField,
} from 'discord.js'
import { embed } from '../embed.js'
import { store } from '../store.js'

const {
  countModNotes,
  countWarns,
} = store

export async function handleUserinfo(interaction: ChatInputCommandInteraction, guild: Guild): Promise<void> {
  const user = interaction.options.getUser('user') ?? interaction.user
  const ephemeral = interaction.options.getBoolean('ephemeral') ?? true
  const member = await guild.members.fetch(user.id).catch(() => null)
  const actor = await guild.members.fetch(interaction.user.id)

  const e = embed
    .info(`User Info - ${user.username}`)
    .setThumbnail(user.displayAvatarURL({ size: 512 }))
    .addFields(
      { name: 'ID', value: user.id, inline: true },
      { name: 'Bot', value: user.bot ? 'yes' : 'no', inline: true },
      {
        name: 'Account created',
        value: `<t:${Math.floor(user.createdTimestamp / 1000)}:F> (<t:${Math.floor(user.createdTimestamp / 1000)}:R>)`,
      },
    )

  if (member) {
    const roles = member.roles.cache
      .filter((r) => r.id !== guild.id)
      .sort((a, b) => b.position - a.position)
    const shownRoles = roles.first(15).map((r) => `<@&${r.id}>`)
    if (member.nickname) e.addFields({ name: 'Nickname', value: member.nickname, inline: true })
    if (member.joinedTimestamp) {
      e.addFields({
        name: 'Joined server',
        value: `<t:${Math.floor(member.joinedTimestamp / 1000)}:F> (<t:${Math.floor(member.joinedTimestamp / 1000)}:R>)`,
      })
    }
    e.addFields({
      name: `Roles (${roles.size})`,
      value: shownRoles.length ? shownRoles.join(' ') + (roles.size > 15 ? ` +${roles.size - 15} more` : '') : 'none',
    })
    if (member.isCommunicationDisabled() && member.communicationDisabledUntilTimestamp) {
      e.addFields({
        name: 'Timed out until',
        value: `<t:${Math.floor(member.communicationDisabledUntilTimestamp / 1000)}:R>`,
        inline: true,
      })
    }
  } else {
    e.addFields({ name: 'Member', value: 'not in this server' })
  }

  // only surface someone's infraction count when the reply is actually private -
  // choosing ephemeral:false is a choice to make the rest of this public, not a
  // choice to broadcast their warning count too
  if (ephemeral && actor.permissions.has(PermissionsBitField.Flags.ModerateMembers)) {
    const total = (countWarns.get(guild.id, user.id) as any).count as number
    e.addFields({ name: 'Warnings', value: `${total}`, inline: true })
    const noteCount = (countModNotes.get(guild.id, user.id) as { count: number }).count
    e.addFields({ name: 'Mod notes', value: `${noteCount}`, inline: true })
  }

  await interaction.reply({ embeds: [e], flags: ephemeral ? MessageFlags.Ephemeral : undefined })
}
