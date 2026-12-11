import { APPEAL_WINDOW_MS } from './appeals.js'
import { inviteCache } from './messagescan.js'
import { pruneExpiredEntries } from './util.js'
import { pruneMigrationSnapshots } from './snapshots.js'
import { VOTE_BALLOT_RETENTION_MS } from './votemute.js'
import { DB_PATH, store } from './store.js'

const { pruneCachedMessages, pruneAuditLogs, pruneScamDetections, pruneStaleAppealOffers, pruneVoteBallots, pruneVoteMutes, prunePurgeTranscripts, backupTo } = store

const MESSAGE_CACHE_RETENTION_MS = 7 * 86_400_000 // 7 days - enough for a normal moderation review window

export function pruneMessageCache() {
  pruneCachedMessages.run(Date.now() - MESSAGE_CACHE_RETENTION_MS)
}

const HISTORY_RETENTION_DAYS = Number(process.env.HISTORY_RETENTION_DAYS ?? 90)
const BACKUP_DIR = process.env.BACKUP_DIR ?? './backups'
const PURGE_TRANSCRIPT_RETENTION_DAYS = Number(process.env.PURGE_TRANSCRIPT_RETENTION_DAYS ?? 90)

export function pruneHistory() {
  const cutoff = Date.now() - HISTORY_RETENTION_DAYS * 86_400_000
  pruneAuditLogs.run(cutoff)
  pruneScamDetections.run(cutoff)
  pruneVoteMutes.run(cutoff)
  if (PURGE_TRANSCRIPT_RETENTION_DAYS > 0) prunePurgeTranscripts.run(Date.now() - PURGE_TRANSCRIPT_RETENTION_DAYS * 86_400_000)
  pruneVoteBallots.run(Date.now() - VOTE_BALLOT_RETENTION_MS)
  pruneStaleAppealOffers.run(Date.now() - Math.max(HISTORY_RETENTION_DAYS * 86_400_000, APPEAL_WINDOW_MS))
  const removedSnapshots = pruneMigrationSnapshots(DB_PATH)
  if (removedSnapshots.length) console.log(`[maintenance] removed ${removedSnapshots.length} old migration snapshot(s)`)
}

export function runBackup() {
  backupTo(BACKUP_DIR).catch((err) => console.error('[backup] failed:', err))
}

// entries are already self-expiring on read (inviteGuildId checks `expires`
// before trusting a cached entry), this just reclaims memory from codes that
// are never looked up again after expiring, so the map doesn't grow forever
// over a long uptime with lots of distinct invite links posted
export function pruneInviteCache() {
  pruneExpiredEntries(inviteCache, Date.now())
}
