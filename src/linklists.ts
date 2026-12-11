import type { DomainLists } from './linkscan.js'
import { store } from './store.js'

const { getGuildSettings, listLinkDomains } = store

export const linkListCache = new Map<string, DomainLists>()

export function getLinkLists(guildId: string): DomainLists {
  const cached = linkListCache.get(guildId)
  if (cached) return cached
  const lists: DomainLists = { block: new Set(), allow: new Set() }
  for (const row of listLinkDomains.all(guildId) as Array<{ domain: string; kind: 'block' | 'allow' }>) {
    lists[row.kind].add(row.domain)
  }
  linkListCache.set(guildId, lists)
  return lists
}

export function describeLinkFilter(s: ReturnType<typeof getGuildSettings>): string {
  if (!s.link_filter_enabled) return 'off'
  const rules = [
    s.link_new_account_hours > 0 ? `accounts under ${s.link_new_account_hours}h old can't post links` : null,
    s.link_new_member_minutes > 0 ? `members in their first ${s.link_new_member_minutes}m can't post links` : null,
  ].filter(Boolean)
  return `on: domain blocklist and shorteners${rules.length ? `, ${rules.join(', ')}` : ''}`
}
