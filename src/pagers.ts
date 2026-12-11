import { PAGE_SIZE, buildCasesPage, clampPage, type PagerFilters, type PagerRow } from './casepager.js'
import { buildFilterPage } from './filterpager.js'
import { store } from './store.js'
import type { StoredFilter } from './wordfilter.js'

const { countCases, listCasesPage, listWordFiltersForGuild } = store

export function renderCasesPage(guildId: string, filters: PagerFilters, requestedPage: number, ownerId: string) {
  const params = { guild_id: guildId, target_id: filters.userId, action_type: filters.action }
  const total = (countCases.get(params) as { n: number }).n
  const page = clampPage(requestedPage, total)
  const rows = listCasesPage.all({ ...params, limit: PAGE_SIZE, offset: page * PAGE_SIZE }) as PagerRow[]
  return buildCasesPage({ rows, total, page, filters, ownerId })
}

export function renderFilterPage(guildId: string, requestedPage: number, ownerId: string) {
  const rows = listWordFiltersForGuild.all(guildId) as StoredFilter[]
  return buildFilterPage({ rows, page: requestedPage, ownerId })
}
