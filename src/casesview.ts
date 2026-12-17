import type { initDb } from './db.js'

export const CASES_PER_PAGE = 20

export type CaseQuery = {
  page: number
  member: string | null
  moderator: string | null
  action: 'ban' | 'kick' | null
  from: number | null
  to: number | null
}

export function listCases(store: ReturnType<typeof initDb>, guildId: string, { page, ...filters }: CaseQuery) {
  const where = `WHERE guild_id = @guildId
    AND (@member IS NULL OR target_id = @member)
    AND (@moderator IS NULL OR moderator_id = @moderator)
    AND (@action IS NULL OR action_type = @action)
    AND (@from IS NULL OR created_at_ms >= @from)
    AND (@to IS NULL OR created_at_ms < @to)`
  const params = { guildId, ...filters }
  const { total } = store.db.prepare(`SELECT COUNT(*) AS total FROM mod_cases ${where}`).get(params) as { total: number }
  const cases = store.db
    .prepare(
      `SELECT case_number AS number, action_type AS action, target_id AS targetId, target_tag AS target,
        moderator_id AS moderatorId, moderator_tag AS moderator, reason, created_at_ms AS at
      FROM mod_cases ${where} ORDER BY case_number DESC LIMIT ${CASES_PER_PAGE} OFFSET @offset`,
    )
    .all({ ...params, offset: page * CASES_PER_PAGE })
  return { cases, total, pages: Math.max(1, Math.ceil(total / CASES_PER_PAGE)) }
}
