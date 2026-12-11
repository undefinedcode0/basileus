import { Colors, RESTJSONErrorCodes } from 'discord.js'
import { client } from './client.js'
import { releaseRaidLock, releaseRaidSlowmode } from './lockdown.js'
import { logModAction } from './modlog.js'
import { Scheduler } from './scheduler.js'
import { clip } from './util.js'
import { store } from './store.js'

const { listDueScheduled, completeScheduled, retryScheduledAt, failScheduled } = store

const fetchGuildOrNull = (id: string) =>
  client.guilds.fetch(id).catch((err) => {
    if (err?.code === RESTJSONErrorCodes.UnknownGuild || err?.code === RESTJSONErrorCodes.MissingAccess) return null
    throw err
  })

export const scheduler = new Scheduler({
  store: { listDue: listDueScheduled, complete: completeScheduled, retryAt: retryScheduledAt, fail: failScheduled },
  handlers: {
    // a guild that is gone for good drops the row; any other failure throws so the scheduler retries it
    unban: async (row) => {
      if (!row.user_id) return
      const guild = await fetchGuildOrNull(row.guild_id)
      if (!guild) return
      try {
        await guild.members.unban(row.user_id, 'Tempban expired')
      } catch (err) {
        if ((err as { code?: number }).code === RESTJSONErrorCodes.UnknownBan) return
        throw err
      }
      await logModAction(row.guild_id, 'Tempban Expired', [{ name: 'User', value: row.user_id }], Colors.Green)
    },
    // releases only what the raid response changed, so it is safe to run again after a partial failure
    raid_release: async (row) => {
      const guild = await fetchGuildOrNull(row.guild_id)
      if (!guild) return
      const lock = await releaseRaidLock(guild)
      const slow = await releaseRaidSlowmode(guild)
      if (lock.failed || slow.failed) throw new Error(`could not restore ${lock.failed + slow.failed} channel(s)`)
      await logModAction(guild.id, 'Raid Response Ended', [
        { name: 'Channels unlocked', value: `${lock.restored}`, inline: true },
        { name: 'Slowmode reset', value: `${slow.restored}`, inline: true },
      ], Colors.Green, 'joins')
    },
  },
  onFail: async (row, error) => {
    await logModAction(row.guild_id, 'Scheduled Action Failed', [
      { name: 'Action', value: row.action, inline: true },
      { name: 'User', value: row.user_id ?? 'n/a', inline: true },
      { name: 'Error', value: clip(error, 500) },
    ], Colors.Red)
  },
})
