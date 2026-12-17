import type { initDb } from './db.js'

export type TranscriptQuery = { id: number | null; member: string | null; page: number }

const PER_PAGE = 100
const HEADER = /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC)\] (.+?) \((\d{17,20})\)(?: \[([^\]]+)\])?$/

// message bodies are indented in the saved text, so they cannot pose as a header
export function parseTranscript(parts: string[]) {
  const messages: { at: string; author: string; authorId: string; tags: string; lines: string[] }[] = []
  for (const line of parts.join('\n').split('\n')) {
    const head = HEADER.exec(line)
    if (head) messages.push({ at: head[1], author: head[2], authorId: head[3], tags: head[4] ?? '', lines: [] })
    else if (line.startsWith('    ')) messages.at(-1)?.lines.push(line.slice(4))
  }
  return messages
}

export function createTranscriptViews(store: ReturnType<typeof initDb>) {
  store.db.exec('CREATE TABLE IF NOT EXISTS dashboard_transcripts (guild_id TEXT PRIMARY KEY)')

  const enabled = (guildId: string) => !!store.db.prepare('SELECT 1 FROM dashboard_transcripts WHERE guild_id = ?').get(guildId)

  function setEnabled(guildId: string, on: boolean) {
    const sql = on ? 'INSERT OR IGNORE INTO dashboard_transcripts VALUES (?)' : 'DELETE FROM dashboard_transcripts WHERE guild_id = ?'
    return store.db.prepare(sql).run(guildId).changes > 0
  }

  async function view(guildId: string, { id, member, page }: TranscriptQuery, canRead: (channelId: string) => Promise<boolean>) {
    if (!enabled(guildId)) return { enabled: false }
    if (id === null) {
      const rows = store.db
        .prepare(
          `SELECT id, channel_id AS channelId, message_count AS count, created_at_ms AS at
          FROM purge_transcripts WHERE guild_id = ? ORDER BY id DESC LIMIT 100`,
        )
        .all(guildId) as { id: number; channelId: string; count: number; at: number }[]
      const allowed = await Promise.all(rows.map((r) => canRead(r.channelId)))
      return { enabled: true, transcripts: rows.filter((_, i) => allowed[i]) }
    }
    const saved = store.getPurgeTranscript(id)
    if (!saved || saved.guild_id !== guildId || !(await canRead(saved.channel_id))) return null
    const all = parseTranscript(saved.parts).filter((m) => !member || m.authorId === member)
    return {
      enabled: true,
      messages: all.slice(page * PER_PAGE, (page + 1) * PER_PAGE),
      pages: Math.max(1, Math.ceil(all.length / PER_PAGE)),
    }
  }

  return { view, setEnabled }
}
