export type AutomodCaseDeps = {
  createModCase: (fields: {
    guild_id: string
    action_type: 'ban' | 'kick'
    target_id: string
    target_tag: string
    moderator_id: string
    moderator_tag: string
    reason: string
    created_at_ms: number
  }) => number
  setAppealCase: { run: (caseNumber: number, appealId: number) => unknown }
}

export type AutomodCaseInput = {
  guildId: string
  action: 'ban' | 'kick'
  target: { id: string; username: string }
  reason: string
  bot: { id: string; username: string }
  appealId: number | null
  now?: number
}

// the bot's own automod removals have no audit-sync case (it skips actions the bot did itself), so they are recorded here.
// never throws: the removal already happened and a bookkeeping failure must not undo or hide it
export function recordAutomodCase(deps: AutomodCaseDeps, input: AutomodCaseInput): number | null {
  let caseNumber: number
  try {
    caseNumber = deps.createModCase({
      guild_id: input.guildId,
      action_type: input.action,
      target_id: input.target.id,
      target_tag: input.target.username,
      moderator_id: input.bot.id,
      moderator_tag: input.bot.username,
      reason: input.reason,
      created_at_ms: input.now ?? Date.now(),
    })
  } catch (err) {
    console.error(`[automod] ${input.target.id} was removed from ${input.guildId} but the case was not saved:`, err)
    return null
  }
  if (input.appealId !== null) {
    try {
      deps.setAppealCase.run(caseNumber, input.appealId)
    } catch (err) {
      console.error(`[automod] appeal ${input.appealId} was not linked to case ${caseNumber}:`, err)
    }
  }
  return caseNumber
}
