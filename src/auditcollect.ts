import { AuditLogEvent } from 'discord.js'
import type { AuditEntryLike, BanListEntry, CaseAction } from './modsync.js'

export async function collectAuditEntries(guild: any, action: CaseAction): Promise<AuditEntryLike[]> {
  const out: AuditEntryLike[] = []
  let before: string | undefined
  for (let page = 0; page < 100; page++) {
    const logs = await guild.fetchAuditLogs({
      type: action === 'ban' ? AuditLogEvent.MemberBanAdd : AuditLogEvent.MemberKick,
      limit: 100,
      before,
    })
    const entries = [...logs.entries.values()] as unknown as AuditEntryLike[]
    if (!entries.length) break
    out.push(...entries)
    if (entries.length < 100) break
    before = entries[entries.length - 1].id
  }
  return out
}

export async function collectBanList(guild: any): Promise<BanListEntry[]> {
  const out: BanListEntry[] = []
  let after: string | undefined
  for (;;) {
    const page = await guild.bans.fetch({ limit: 1000, after })
    if (!page.size) break
    for (const b of page.values()) out.push({ userId: b.user.id, username: b.user.username ?? null, reason: b.reason ?? null })
    if (page.size < 1000) break
    after = page.lastKey()
  }
  return out
}
