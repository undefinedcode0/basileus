import { client } from './client.js'
import { APPEAL_OFFER_DM, inviteUrl, type AppealAction } from './appeals.js'
import { getLogChannel } from './modlog.js'
import { store } from './store.js'
import { siteUrl } from './siteurl.js'

const { getGuildSettings, insertAppeal } = store

export type AppealOffer =
  | { state: 'off' }
  | { state: 'unavailable'; why: string }
  | { state: 'offered'; id: number; link: string }

export async function createAppealOffer(
  args: { guildId: string; userId: string; action: AppealAction; reason: string; moderatorId: string },
  wanted: boolean,
): Promise<AppealOffer> {
  if (!wanted) return { state: 'off' }
  const s = getGuildSettings(args.guildId)
  if (!s.appeal_guild_id || !s.appeal_invite_code) {
    return { state: 'unavailable', why: 'no appeals server is set, see `/config setappealserver`' }
  }
  if (!client.guilds.cache.has(s.appeal_guild_id)) {
    return { state: 'unavailable', why: 'the bot is no longer in the appeals server' }
  }
  if (!(await getLogChannel(args.guildId))) {
    return { state: 'unavailable', why: 'no log channel is set for moderation logs, see `/config setlogchannel`' }
  }
  const id = insertAppeal({
    guild_id: args.guildId,
    user_id: args.userId,
    action: args.action,
    action_reason: args.reason,
    moderator_id: args.moderatorId,
    created_at_ms: Date.now(),
  })
  return { state: 'offered', id, link: inviteUrl(s.appeal_invite_code) }
}

export const appealOfferText = (offer: AppealOffer) =>
  offer.state === 'offered' ? APPEAL_OFFER_DM(offer.id, offer.link, siteUrl()) : ''

export function appealFields(offer: AppealOffer, dmSent: boolean) {
  if (offer.state === 'offered') {
    const value = dmSent ? `Offered (ID ${offer.id})` : `Created (ID ${offer.id}) but the DM could not be delivered`
    return [{ name: 'Appeal', value, inline: false }]
  }
  if (offer.state === 'unavailable') return [{ name: 'Appeal', value: `Not offered: ${offer.why}`, inline: false }]
  return []
}
