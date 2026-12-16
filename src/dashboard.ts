import { PermissionsBitField } from 'discord.js'
import { client } from './client.js'
import { createDashboardServer, MIN_SECRET_LENGTH } from './dashboardapi.js'
import { logModAction } from './modlog.js'
import { store } from './store.js'

export function startDashboard() {
  const secret = (process.env.DASHBOARD_SECRET ?? '').trim()
  if (!secret) return
  if (secret.length < MIN_SECRET_LENGTH) {
    console.warn(`[dashboard] DASHBOARD_SECRET is under ${MIN_SECRET_LENGTH} characters, dashboard api is off`)
    return
  }
  const port = Number(process.env.DASHBOARD_PORT ?? 8788)

  const server = createDashboardServer({
    secret,
    async manager(guildId, userId) {
      const guild = client.guilds.cache.get(guildId)
      if (!guild) return null
      const member = await guild.members.fetch(userId).catch(() => null)
      if (!member?.permissions.has(PermissionsBitField.Flags.ManageGuild)) return null
      return { guild: { id: guild.id, name: guild.name, icon: guild.icon }, username: member.user.username }
    },
    getSettings: store.getGuildSettings,
    updateSettings: store.updateGuildSettings,
    logChange: (guildId, userId, username, changes) =>
      logModAction(guildId, 'Dashboard Settings Changed', [
        { name: 'Changes', value: changes.map((c) => `${c.name}: ${c.from} to ${c.to}`).join('\n') },
        { name: 'Moderator', value: `${username} (${userId})`, inline: true },
      ]),
  })

  server.on('error', (err) => console.error('[dashboard] server error:', err.message))
  server.listen(port, '127.0.0.1', () => console.log(`[dashboard] listening on 127.0.0.1:${port}`))
}
