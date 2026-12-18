import { Colors, type Guild, type User } from 'discord.js'
import { type AppealOffer, appealOfferText, createAppealOffer } from './appealoffer.js'
import { modActionLimiter } from './modguards.js'
import { logModAction } from './modlog.js'
import { store } from './store.js'
import { MOD_ACTION_DM, formatDuration } from './util.js'

const { setAppealCase, deleteAppeal, scheduleAction, cancelScheduledActions, createModCase } = store

export type BanInput = {
  guild: Guild
  target: User
  actorId: string
  actorTag: string
  reason: string
  deleteDays: number
  banMs: number | null
  appealWanted: boolean
}

export type BanOutcome =
  | { done: false }
  | { done: true; title: string; offer: AppealOffer; dmSent: boolean; expiresStamp: string | null; problems: string[] }

// the caller has already checked permission, hierarchy and the rate limit
export async function executeBan(input: BanInput): Promise<BanOutcome> {
  const { guild, target, actorId, actorTag, reason, deleteDays, banMs, appealWanted } = input
  const expiresAt = banMs ? Date.now() + banMs : null
  const expiresStamp = expiresAt ? `<t:${Math.floor(expiresAt / 1000)}:F>` : null

  let offer: AppealOffer = { state: 'off' }
  let dmSent = false
  try {
    // same reasoning as kick: DM before the ban, while the relationship
    // that lets the bot open a DM channel still exists. Best-effort.
    offer = await createAppealOffer(
      { guildId: guild.id, userId: target.id, action: 'ban', reason, moderatorId: actorId },
      appealWanted,
    )
    dmSent = await target
      .send(MOD_ACTION_DM(guild.name, 'banned', reason) + (expiresStamp ? `\n\nThis ban expires ${expiresStamp}.` : '') + appealOfferText(offer))
      .then(() => true)
      .catch(() => false)
    await guild.members.ban(target.id, {
      reason,
      deleteMessageSeconds: deleteDays * 24 * 60 * 60,
    })
  } catch (err) {
    console.error(`[ban] could not ban ${target.id} in ${guild.id}:`, err)
    if (offer.state === 'offered') deleteAppeal.run(offer.id)
    modActionLimiter.release(`${guild.id}:${actorId}`)
    return { done: false }
  }

  // the ban is done from here on, so nothing below may report it as failed
  const problems: string[] = []
  try {
    if (expiresAt) {
      scheduleAction({ guild_id: guild.id, user_id: target.id, action: 'unban', execute_at_ms: expiresAt })
    } else {
      cancelScheduledActions(guild.id, target.id, 'unban')
    }
  } catch (err) {
    console.error(`[ban] ${target.id} banned in ${guild.id} but the unban schedule failed:`, err)
    problems.push(expiresAt ? 'The unban could not be scheduled, so this ban will not expire on its own.' : 'Pending unbans for this user could not be cleared.')
  }

  let caseNumber: ReturnType<typeof createModCase> | null = null
  try {
    caseNumber = createModCase({
      guild_id: guild.id,
      action_type: 'ban',
      target_id: target.id,
      target_tag: target.username,
      moderator_id: actorId,
      moderator_tag: actorTag,
      reason: banMs ? `[Tempban ${formatDuration(banMs)}] ${reason}` : reason,
      created_at_ms: Date.now(),
    })
  } catch (err) {
    console.error(`[ban] ${target.id} banned in ${guild.id} but the case was not saved:`, err)
    problems.push('The case could not be saved.')
  }
  if (caseNumber !== null && offer.state === 'offered') {
    try {
      setAppealCase.run(caseNumber, offer.id)
    } catch (err) {
      console.error(`[ban] appeal ${offer.id} was not linked to case ${caseNumber}:`, err)
      problems.push('The appeal could not be linked to the case.')
    }
  }

  const title = caseNumber !== null ? `User Banned - Case #${caseNumber}` : 'User Banned'
  await logModAction(guild.id, title, [
    { name: 'User', value: `${target.username} (${target.id})` },
    ...(expiresStamp ? [{ name: 'Expires', value: expiresStamp }] : []),
    { name: 'Moderator', value: `${actorTag} (${actorId})`, inline: true },
    { name: 'Reason', value: reason },
    ...(problems.length ? [{ name: 'Problems', value: problems.join('\n') }] : []),
  ], Colors.Red).catch((err) => console.error('[ban] could not write the mod log:', err))
  return { done: true, title, offer, dmSent, expiresStamp, problems }
}
