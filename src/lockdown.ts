import {
  ChannelType,
  Colors,
  PermissionsBitField,
  RESTJSONErrorCodes,
  type Guild,
  type GuildBasedChannel,
  type PermissionOverwriteManager,
} from 'discord.js'
import { store } from './store.js'
import { bitsToPermissionMap, lockdownBitsFor, lockdownRestoreMap } from './lockdownperms.js'
import { logModAction } from './modlog.js'
import { clip, formatDuration } from './util.js'

const {
  upsertLockdownSnapshot,
  getLockdownSnapshot,
  deleteLockdownSnapshot,
  scheduleAction,
  hasPendingScheduled,
  listLockdownSnapshotsBySource,
  upsertSlowmodeSnapshot,
  listSlowmodeSnapshots,
  deleteSlowmodeSnapshot,
  getGuildSettings,
} = store

// ---------------------------------------------------------------------------
// Permission / overwrite utilities
// ---------------------------------------------------------------------------

function hasPermissionOverwrites(ch: GuildBasedChannel): ch is GuildBasedChannel & {
  permissionOverwrites: PermissionOverwriteManager
} {
  const po = (ch as any).permissionOverwrites
  return po && typeof po.edit === 'function'
}

// ---------------------------------------------------------------------------
// Lockdown helpers
// ---------------------------------------------------------------------------

export async function setChannelLockdown(
  guildId: string,
  channel: GuildBasedChannel,
  enabled: boolean,
  source: 'manual' | 'raid' = 'manual',
) {
  if (!hasPermissionOverwrites(channel)) return { changed: false, skipped: true as const }

  const guild = channel.guild
  if (!guild) return { changed: false, skipped: true as const }
  const everyoneId = guild.roles.everyone.id

  const overwrites = channel.permissionOverwrites.cache.get(everyoneId)
  const allowBits = BigInt(overwrites?.allow.bitfield ?? 0n)
  const denyBits = BigInt(overwrites?.deny.bitfield ?? 0n)

  if (enabled) {
    const addDeny = lockdownBitsFor(channel.type)
    if (addDeny === null) return { changed: false, skipped: true as const }

    // already closed to @everyone and not locked by us: nothing to change, nothing to restore later
    const alreadyLocked = getLockdownSnapshot.get(guildId, channel.id, everyoneId) !== undefined
    if (!alreadyLocked && (denyBits & addDeny) === addDeny) return { changed: false, skipped: false as const }

    upsertLockdownSnapshot.run({
      guild_id: guildId,
      channel_id: channel.id,
      role_id: everyoneId,
      allow_bits: allowBits.toString(),
      deny_bits: denyBits.toString(),
      created_at_ms: Date.now(),
      source,
    })

    await channel.permissionOverwrites.edit(
      everyoneId,
      bitsToPermissionMap(addDeny, false) as any,
    )
    return { changed: true, skipped: false as const }
  }

  const snap = getLockdownSnapshot.get(guildId, channel.id, everyoneId) as
    | { allow_bits: string; deny_bits: string }
    | undefined

  if (!snap) return { changed: false, skipped: false as const }

  const lockBits = lockdownBitsFor(channel.type)
  if (lockBits === null) {
    deleteLockdownSnapshot.run(guildId, channel.id, everyoneId)
    return { changed: false, skipped: true as const }
  }

  const restore = lockdownRestoreMap(lockBits, BigInt(snap.allow_bits), BigInt(snap.deny_bits))
  await channel.permissionOverwrites.edit(everyoneId, restore as any)
  deleteLockdownSnapshot.run(guildId, channel.id, everyoneId)
  return { changed: true, skipped: false as const }
}

// ---------------------------------------------------------------------------
// Raid response: lock or slow the server when the join gate fires, then undo it on a timer
// ---------------------------------------------------------------------------

const raidPause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const fetchChannelOrNull = (guild: Guild, id: string) =>
  guild.channels.fetch(id).catch((err) => {
    if (err?.code === RESTJSONErrorCodes.UnknownChannel) return null
    throw err
  })

async function applyRaidLock(guild: Guild) {
  const channels = await guild.channels.fetch()
  let changed = 0
  let failed = 0
  for (const [, ch] of channels) {
    if (!ch) continue
    try {
      const res = await setChannelLockdown(guild.id, ch, true, 'raid')
      if (res.changed) {
        changed++
        await raidPause(150)
      }
    } catch {
      failed++
    }
  }
  return { changed, failed }
}

// only touches channels the raid response itself locked, a manual lockdown claims its channels in the snapshot table
export async function releaseRaidLock(guild: Guild) {
  const everyoneId = guild.roles.everyone.id
  const rows = listLockdownSnapshotsBySource.all(guild.id, 'raid') as Array<{ channel_id: string }>
  let restored = 0
  let failed = 0
  for (const row of rows) {
    try {
      const ch = await fetchChannelOrNull(guild, row.channel_id)
      if (!ch) {
        deleteLockdownSnapshot.run(guild.id, row.channel_id, everyoneId)
        continue
      }
      const res = await setChannelLockdown(guild.id, ch, false)
      if (res.changed) {
        restored++
        await raidPause(150)
      }
    } catch {
      failed++
    }
  }
  return { restored, failed }
}

async function applyRaidSlowmode(guild: Guild, seconds: number) {
  const channels = await guild.channels.fetch()
  let changed = 0
  let failed = 0
  for (const [, ch] of channels) {
    if (!ch || ch.type !== ChannelType.GuildText) continue
    if (!ch.permissionsFor(guild.roles.everyone)?.has(PermissionsBitField.Flags.SendMessages)) continue
    if (ch.rateLimitPerUser >= seconds) continue
    try {
      upsertSlowmodeSnapshot.run({
        guild_id: guild.id,
        channel_id: ch.id,
        prev_seconds: ch.rateLimitPerUser,
        applied_seconds: seconds,
        created_at_ms: Date.now(),
      })
      await ch.setRateLimitPerUser(seconds, 'Raid response')
      changed++
      await raidPause(150)
    } catch {
      failed++
    }
  }
  return { changed, failed }
}

// a channel whose slowmode a moderator changed in the meantime is left alone
export async function releaseRaidSlowmode(guild: Guild) {
  const rows = listSlowmodeSnapshots.all(guild.id) as Array<{ channel_id: string; prev_seconds: number; applied_seconds: number }>
  let restored = 0
  let failed = 0
  for (const row of rows) {
    try {
      const ch = await fetchChannelOrNull(guild, row.channel_id)
      if (ch && ch.type === ChannelType.GuildText && ch.rateLimitPerUser === row.applied_seconds) {
        await ch.setRateLimitPerUser(row.prev_seconds, 'Raid response over')
        restored++
        await raidPause(150)
      }
      deleteSlowmodeSnapshot.run(guild.id, row.channel_id)
    } catch {
      failed++
    }
  }
  return { restored, failed }
}

export async function startOrExtendRaidResponse(
  guild: Guild,
  s: ReturnType<typeof getGuildSettings>,
  targets: string[],
  rule: string,
) {
  const releaseAt = Date.now() + s.raid_response_minutes * 60_000
  const alreadyActive = hasPendingScheduled(guild.id, null, 'raid_release')
  // scheduled before anything changes, so even a crash halfway still ends with the release running
  scheduleAction({ guild_id: guild.id, user_id: null, action: 'raid_release', execute_at_ms: releaseAt })
  if (alreadyActive) return

  let outcome = { changed: 0, failed: 0 }
  let error: string | null = null
  try {
    outcome = s.raid_response_mode === 'lock'
      ? await applyRaidLock(guild)
      : await applyRaidSlowmode(guild, s.raid_slowmode_seconds)
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }

  const response = s.raid_response_mode === 'lock'
    ? `Locked ${outcome.changed} channel(s)`
    : `${s.raid_slowmode_seconds}s slowmode on ${outcome.changed} channel(s)`
  const accounts = targets.slice(0, 10).map((id) => {
    const m = guild.members.cache.get(id)
    return m ? `${m.user.username} (${id}), account ${formatDuration(Date.now() - m.user.createdTimestamp)} old` : id
  })
  if (targets.length > 10) accounts.push(`and ${targets.length - 10} more`)

  await logModAction(guild.id, 'Raid Response Triggered', [
    { name: 'Trigger', value: `${targets.length} new accounts, ${rule}` },
    { name: 'Response', value: response, inline: true },
    { name: 'Lifts', value: `<t:${Math.floor(releaseAt / 1000)}:R>, pushed back while more accounts join`, inline: true },
    ...(error || outcome.failed
      ? [{
          name: 'Problems',
          value: error
            ? `Could not apply it: ${clip(error, 200)}`
            : `${outcome.failed} channel(s) could not be changed. Check that I have Manage Channels.`,
        }]
      : []),
    { name: 'Accounts', value: accounts.join('\n') },
  ], Colors.Red, 'joins')
}
