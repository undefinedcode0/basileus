import type { initDb } from './db.js'
import { validateRegexSafety } from './regex-safety.js'
import { MAX_WORD_FILTERS, parseWordSource, planWordAdd, planWordRemoval, type StoredFilter } from './wordfilter.js'

export type WordEdit = { add: string; label: string } | { remove: string } | { removeId: number }
export type WordList = { filters: { id: number; label: string; text: string }[] }

const STALE = 'the list changed while saving, try again'

export function createWordOps(store: ReturnType<typeof initDb>) {
  const rows = (guildId: string) => store.listWordFiltersForGuild.all(guildId) as StoredFilter[]

  const list = (guildId: string): WordList => ({
    filters: rows(guildId).map((r) => ({
      id: r.id,
      label: r.label,
      text: parseWordSource(r.source)?.terms.join(', ') ?? `regex: ${r.pattern}`,
    })),
  })

  async function allSafe(patterns: string[]) {
    for (const pattern of patterns) {
      if (!(await validateRegexSafety(pattern, 'i')).safe) return false
    }
    return true
  }

  // resolves to { summary } on success and { problem } when nothing was changed
  async function edit(guildId: string, userId: string, change: WordEdit): Promise<{ summary: string } | { problem: string }> {
    if ('removeId' in change) {
      if (!store.deleteWordFilterById(change.removeId, guildId)) return { problem: 'no such filter' }
      return { summary: `removed filter #${change.removeId}` }
    }

    const before = rows(guildId)
    const unchanged = () => JSON.stringify(rows(guildId)) === JSON.stringify(before)
    const insert = (label: string, pattern: string, source: unknown) =>
      store.insertWordFilter({
        guild_id: guildId,
        pattern,
        flags: 'i',
        label,
        added_by: userId,
        source: JSON.stringify(source),
        created_at_ms: Date.now(),
      })

    if ('add' in change) {
      const existing = before.filter((r) => r.flags === 'i').map((r) => r.pattern)
      const plan = planWordAdd(change.add, { leet: true, gap: false, repeat: 0, boundaries: true }, existing)
      if (!plan.entries.length) return { problem: plan.duplicates ? 'those words are already covered' : 'no usable words' }
      if (before.length + plan.entries.length > MAX_WORD_FILTERS) return { problem: 'too many patterns, remove some first' }
      if (!(await allSafe(plan.patterns))) return { problem: 'a pattern failed the safety check' }
      if (!unchanged()) return { problem: STALE }
      store.db.transaction(() =>
        plan.entries.forEach((e, i) => insert(plan.entries.length > 1 ? `${change.label} ${i + 1}` : change.label, e.pattern, e.source)),
      )()
      const left = plan.skipped.length + plan.unsafe.length
      return { summary: `added ${plan.entries.length} pattern(s)${left ? `, left out ${left} unusable word(s)` : ''}` }
    }

    const plan = planWordRemoval(before, change.remove)
    if (!plan.removed.length) return { problem: 'none of those words are in an editable filter' }
    if (!(await allSafe([...plan.updates, ...plan.inserts].map((p) => p.pattern)))) return { problem: 'a pattern failed the safety check' }
    if (!unchanged()) return { problem: STALE }
    store.db.transaction(() => {
      for (const u of plan.updates) {
        store.updateWordFilterPattern.run({ id: u.id, guild_id: guildId, pattern: u.pattern, source: JSON.stringify(u.source) })
      }
      for (const id of plan.deletes) store.deleteWordFilterById(id, guildId)
      for (const ins of plan.inserts) insert(ins.label, ins.pattern, ins.source)
    })()
    return { summary: `removed ${plan.removed.length} word(s)` }
  }

  return { list, edit }
}
