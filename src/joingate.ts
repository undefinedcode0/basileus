import { Colors, GuildMember } from 'discord.js'
import { type AppealOffer, appealOfferText, createAppealOffer } from './appealoffer.js'
import { shouldOfferBurstAppeal } from './appeals.js'
import { recordAutomodCase } from './automodcase.js'
import { client } from './client.js'
import { startOrExtendRaidResponse } from './lockdown.js'
import { logModAction } from './modlog.js'
import { JOIN_GATE_KICK_DM, type JoinState, registerYoungJoin } from './util.js'
import { store } from './store.js'

const { deleteAppeal, getGuildSettings, createModCase, setAppealCase } = store

export const joinTracker = new Map<string, JoinState>()

async function handleJoinGate(member: GuildMember) {
  if (member.user.bot) return
  const s = getGuildSettings(member.guild.id)
  if (!s.join_gate_enabled) return

  const now = Date.now()
  if ((now - member.user.createdTimestamp) / 86_400_000 >= s.join_gate_min_age_days) return

  const state = joinTracker.get(member.guild.id) ?? { joins: [], activeUntil: 0 }
  joinTracker.set(member.guild.id, state)
  const result = registerYoungJoin(state, member.id, now, s.join_gate_burst, s.join_gate_window_seconds * 1000)
  if (!result) return
  const { targets, wasActive } = result

  const rule = `accounts under ${s.join_gate_min_age_days}d old, ${s.join_gate_burst}+ joins within ${s.join_gate_window_seconds}s`

  if (s.raid_response_mode !== 'off') {
    startOrExtendRaidResponse(member.guild, s, targets, rule).catch((err) => console.error('[raid] response error:', err))
  }

  if (s.join_gate_action === 'kick') {
    const kicked: string[] = []
    const offerAppeals = shouldOfferBurstAppeal(targets.length)
    const kickReason = `Join gate: account under ${s.join_gate_min_age_days}d old during a join burst`
    for (const id of targets) {
      const m = id === member.id ? member : await member.guild.members.fetch(id).catch(() => null)
      if (!m) continue
      const offer: AppealOffer = offerAppeals
        ? await createAppealOffer(
            { guildId: member.guild.id, userId: m.id, action: 'kick', reason: kickReason, moderatorId: client.user?.id ?? 'automod' },
            true,
          )
        : { state: 'off' }
      if (offer.state === 'offered') {
        await m.user.send(JOIN_GATE_KICK_DM(member.guild.name) + appealOfferText(offer)).catch(() => {})
      }
      const ok = await m
        .kick(kickReason)
        .then(() => true)
        .catch(() => false)
      if (!ok && offer.state === 'offered') deleteAppeal.run(offer.id)
      if (ok) {
        const caseNumber = recordAutomodCase(
          { createModCase, setAppealCase },
          {
            guildId: member.guild.id,
            action: 'kick',
            target: { id: m.id, username: m.user.username },
            reason: kickReason,
            bot: { id: client.user?.id ?? 'automod', username: client.user?.username ?? 'Basileus' },
            appealId: offer.state === 'offered' ? offer.id : null,
          },
        )
        kicked.push(`${m.user.username} (${m.id})${caseNumber !== null ? `, case #${caseNumber}` : ''}`)
      }
    }
    if (kicked.length) {
      await logModAction(
        member.guild.id,
        'Join Gate: Accounts Kicked',
        [
          { name: 'Accounts', value: kicked.join('\n') },
          { name: 'Rule', value: rule },
        ],
        Colors.Red,
        'joins',
      )
    }
  } else if (!wasActive) {
    await logModAction(
      member.guild.id,
      'Join Gate: Possible Raid',
      [
        { name: 'Burst', value: `${targets.length} new accounts joined within ${s.join_gate_window_seconds}s` },
        { name: 'Latest', value: `${member.user.username} (${member.id})` },
        { name: 'Rule', value: rule },
      ],
      Colors.Yellow,
      'joins',
    )
  }
}

client.on('guildMemberAdd', (member) => {
  handleJoinGate(member).catch((err) => console.error('[joingate] handler error:', err))
})
