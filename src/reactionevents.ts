import { Colors, type MessageReaction, type PartialMessageReaction, type PartialUser, type User } from 'discord.js'
import { client } from './client.js'
import { type ReactionRoleRow } from './db.js'
import { logModAction } from './modlog.js'
import { emojiKey, siblingMappings } from './reactionroles.js'
import { reactionRoleBlockReason } from './reactiontargets.js'
import { store } from './store.js'

const { getReactionRole, listReactionRolesForMessage, deleteReactionRolesForMessage, deleteReactionRolesForRole } = store

const reactionRoleWarned = new Map<string, number>()

async function applyReactionRole(
  reaction: MessageReaction | PartialMessageReaction,
  user: User | PartialUser,
  adding: boolean,
) {
  if (user.bot) return
  const key = emojiKey(reaction.emoji)
  if (!key) return
  const row = getReactionRole.get(reaction.message.id, key) as ReactionRoleRow | undefined
  if (!row) return

  const guild = client.guilds.cache.get(row.guild_id)
  if (!guild) return
  const role = guild.roles.cache.get(row.role_id)
  if (!role) {
    deleteReactionRolesForRole.run(guild.id, row.role_id)
    return
  }
  const member = await guild.members.fetch(user.id).catch(() => null)
  if (!member) return

  if (!adding) {
    if (member.roles.cache.has(role.id)) await member.roles.remove(role, 'Reaction role removed')
    return
  }

  const blocked = reactionRoleBlockReason(guild, role)
  if (blocked) {
    const last = reactionRoleWarned.get(role.id) ?? 0
    if (Date.now() - last > 10 * 60_000) {
      reactionRoleWarned.set(role.id, Date.now())
      await logModAction(
        guild.id,
        'Reaction Role Not Given',
        [
          { name: 'Role', value: `<@&${role.id}>`, inline: true },
          { name: 'Member', value: `<@${user.id}>`, inline: true },
          { name: 'Why', value: blocked },
        ],
        Colors.Orange,
      )
    }
    return
  }

  if (!member.roles.cache.has(role.id)) await member.roles.add(role, 'Reaction role')

  if (row.exclusive) {
    const siblings = siblingMappings(listReactionRolesForMessage.all(row.message_id) as ReactionRoleRow[], key, role.id)
    for (const other of siblings) {
      const otherRole = guild.roles.cache.get(other.role_id)
      if (otherRole && member.roles.cache.has(otherRole.id)) {
        await member.roles.remove(otherRole, 'Reaction role (exclusive)').catch(() => {})
      }
      for (const r of reaction.message.reactions.cache.values()) {
        if (emojiKey(r.emoji) === other.emoji_key) await r.users.remove(user.id).catch(() => {})
      }
    }
  }
}

client.on('messageReactionAdd', (reaction, user) => {
  applyReactionRole(reaction, user, true).catch((err) => console.error('[reaction role] add failed:', err))
})

client.on('messageReactionRemove', (reaction, user) => {
  applyReactionRole(reaction, user, false).catch((err) => console.error('[reaction role] remove failed:', err))
})

client.on('messageDelete', (msg) => {
  deleteReactionRolesForMessage.run(msg.id)
})

client.on('messageDeleteBulk', (msgs) => {
  for (const id of msgs.keys()) deleteReactionRolesForMessage.run(id)
})

client.on('roleDelete', (role) => {
  deleteReactionRolesForRole.run(role.guild.id, role.id)
})
