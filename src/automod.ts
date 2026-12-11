export const AUTOMOD_FEATURES = ['ads', 'invites', 'mentions', 'spam', 'links', 'votemute'] as const

export type AutomodFeature = (typeof AUTOMOD_FEATURES)[number]

export const AUTOMOD_FEATURE_LABELS: Record<AutomodFeature, string> = {
  ads: 'advertisement filter',
  invites: 'invite link filter',
  mentions: 'mention spam limit',
  spam: 'cross-channel spam guard',
  links: 'link scam filter',
  votemute: 'member vote mute',
}

export const isAutomodFeature = (value: string): value is AutomodFeature => (AUTOMOD_FEATURES as readonly string[]).includes(value)

// threads inherit the exemption of the channel they sit in, which also covers forum posts
export function isChannelExempt(
  exemptions: Partial<Record<string, string[]>>,
  feature: AutomodFeature,
  channelId: string,
  parentId?: string | null,
): boolean {
  const ids = exemptions[feature]
  if (!ids) return false
  return ids.includes(channelId) || (!!parentId && ids.includes(parentId))
}

export function describeExemptions(exemptions: Partial<Record<string, string[]>>): string {
  const lines = AUTOMOD_FEATURES.filter((f) => exemptions[f]?.length).map(
    (f) => `**${f}**: ${exemptions[f]!.map((id) => `<#${id}>`).join(' ')}`,
  )
  return lines.length ? lines.join('\n').slice(0, 1000) : '*none*'
}
