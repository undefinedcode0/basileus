import { store } from './store.js'
import { compileWordFilters, type CompiledWordFilter, type WordFilterRow } from './wordfilter.js'

const { listWordFiltersForGuild } = store

// compiled filters are cached per guild to avoid recompiling every regex on
// every single message - invalidated explicitly on /wordfilter add/remove
const wordFilterCache = new Map<string, CompiledWordFilter[]>()

export function getCompiledWordFilters(guildId: string): CompiledWordFilter[] {
  const cached = wordFilterCache.get(guildId)
  if (cached) return cached
  const rows = listWordFiltersForGuild.all(guildId) as WordFilterRow[]
  const compiled = compileWordFilters(rows, (row, err) =>
    console.error(`[wordfilter] skipping filter #${row.id} in guild ${guildId}: ${err.message}`),
  )
  wordFilterCache.set(guildId, compiled)
  return compiled
}

export function invalidateWordFilterCache(guildId: string) {
  wordFilterCache.delete(guildId)
}
