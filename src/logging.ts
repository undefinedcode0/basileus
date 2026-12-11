export const LOG_CATEGORIES = ['moderation', 'messages', 'automod', 'joins', 'members'] as const

export type LogCategory = (typeof LOG_CATEGORIES)[number]

export const LOG_CATEGORY_DESCRIPTIONS: Record<LogCategory, string> = {
  moderation: 'warns, kicks, bans, timeouts, cases, lockdowns, slowmode, purges and appeals',
  messages: 'message edits and deletes',
  automod: 'word, invite, ad and mention filters, plus antiscam detections',
  joins: 'join gate raid alerts and kicks',
  members: 'member joins, leaves and role changes, only logged once this category has its own channel',
}

export const isLogCategory = (value: string): value is LogCategory => (LOG_CATEGORIES as readonly string[]).includes(value)

// a category with its own channel uses it, everything else falls back to the default log channel
export function resolveLogChannelId(
  category: LogCategory,
  overrides: Partial<Record<string, string>>,
  fallback: string | null,
): string | null {
  return overrides[category] ?? fallback
}
