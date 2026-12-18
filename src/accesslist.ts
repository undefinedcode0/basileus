import type { initDb } from './db.js'

export const MAX_LISTED = 50

export type AccessEntry = { userId: string; username: string; addedBy: string; at: number }
export type AccessEdit = { add: string } | { remove: string }

export function createAccessList(store: ReturnType<typeof initDb>) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS dashboard_access (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    added_by TEXT NOT NULL,
    added_at_ms INTEGER NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`)

  const list = (guildId: string) =>
    store.db
      .prepare('SELECT user_id AS userId, username, added_by AS addedBy, added_at_ms AS at FROM dashboard_access WHERE guild_id = ? ORDER BY added_at_ms, user_id')
      .all(guildId) as AccessEntry[]

  const has = (guildId: string, userId: string) =>
    !!store.db.prepare('SELECT 1 FROM dashboard_access WHERE guild_id = ? AND user_id = ?').get(guildId, userId)

  const guildsFor = (userId: string) =>
    (store.db.prepare('SELECT guild_id AS id FROM dashboard_access WHERE user_id = ?').all(userId) as { id: string }[]).map((r) => r.id)

  function add(guildId: string, userId: string, username: string, addedBy: string, now = Date.now()): 'added' | 'exists' | 'full' {
    if (has(guildId, userId)) return 'exists'
    const { total } = store.db.prepare('SELECT COUNT(*) AS total FROM dashboard_access WHERE guild_id = ?').get(guildId) as { total: number }
    if (total >= MAX_LISTED) return 'full'
    store.db.prepare('INSERT INTO dashboard_access VALUES (?, ?, ?, ?, ?)').run(guildId, userId, username, addedBy, now)
    return 'added'
  }

  const remove = (guildId: string, userId: string) =>
    store.db.prepare('DELETE FROM dashboard_access WHERE guild_id = ? AND user_id = ?').run(guildId, userId).changes > 0

  return { list, has, guildsFor, add, remove }
}
