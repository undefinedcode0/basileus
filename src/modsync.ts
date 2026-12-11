export type CaseAction = 'ban' | 'kick'
export type CaseSource = 'bot' | 'audit' | 'import'

export type AuditEntryLike = {
  id: string
  targetId: string | null
  target?: { username?: string } | null
  executorId: string | null
  executor?: { username?: string } | null
  reason: string | null
  createdTimestamp: number
}

export type ExternalCase = {
  guild_id: string
  action_type: CaseAction
  target_id: string
  target_tag: string
  moderator_id: string
  moderator_tag: string
  reason: string
  created_at_ms: number
  source: CaseSource
  audit_entry_id: string | null
}

export const UNKNOWN_MODERATOR_ID = '0'
export const UNKNOWN_DATE_MS = 0
export const NO_REASON = 'No reason provided.'

// reasons the bot writes when its own automation bans or kicks; used to leave those
// out of an import when the ban list cannot say who executed the ban
const BOT_REASON_PREFIXES = ['Automated:', 'Join gate:']

export function isBotAutomationReason(reason: string | null | undefined): boolean {
  return !!reason && BOT_REASON_PREFIXES.some((p) => reason.startsWith(p))
}

export function entryToCase(guildId: string, action: CaseAction, entry: AuditEntryLike, source: CaseSource): ExternalCase | null {
  if (!entry.targetId) return null
  return {
    guild_id: guildId,
    action_type: action,
    target_id: entry.targetId,
    target_tag: entry.target?.username ?? entry.targetId,
    moderator_id: entry.executorId ?? UNKNOWN_MODERATOR_ID,
    moderator_tag: entry.executor?.username ?? 'Unknown',
    reason: entry.reason?.trim() || NO_REASON,
    created_at_ms: entry.createdTimestamp,
    source,
    audit_entry_id: entry.id,
  }
}

export type RecordDeps = {
  hasAuditEntry: (guildId: string, entryId: string) => boolean
  createModCase: (fields: ExternalCase) => number
}

// returns the new case number, or null when the entry should not become a case
export function recordExternalEntry(
  deps: RecordDeps,
  botId: string | undefined,
  guildId: string,
  action: CaseAction,
  entry: AuditEntryLike,
): number | null {
  if (botId && entry.executorId === botId) return null
  const fields = entryToCase(guildId, action, entry, 'audit')
  if (!fields) return null
  if (deps.hasAuditEntry(guildId, entry.id)) return null
  return deps.createModCase(fields)
}

export type ExistingCase = { target_id: string; action_type: CaseAction; audit_entry_id: string | null }
export type BanListEntry = { userId: string; username: string | null; reason: string | null }

export type ImportPlan = {
  toInsert: ExternalCase[]
  skippedExisting: number
  skippedBot: number
}

const compareIds = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)

export function planImport(args: {
  guildId: string
  botId: string | undefined
  audit: { action: CaseAction; entry: AuditEntryLike }[]
  bans: BanListEntry[]
  existing: ExistingCase[]
}): ImportPlan {
  const { guildId, botId } = args
  const seenAuditIds = new Set(args.existing.map((c) => c.audit_entry_id).filter((id): id is string => !!id))
  const bannedTargets = new Set(args.existing.filter((c) => c.action_type === 'ban').map((c) => c.target_id))
  const toInsert: ExternalCase[] = []
  let skippedExisting = 0
  let skippedBot = 0

  const ordered = [...args.audit].sort((a, b) => a.entry.createdTimestamp - b.entry.createdTimestamp)
  for (const { action, entry } of ordered) {
    if (!entry.targetId) continue
    if (botId && entry.executorId === botId) {
      skippedBot++
      continue
    }
    if (seenAuditIds.has(entry.id)) {
      skippedExisting++
      continue
    }
    const fields = entryToCase(guildId, action, entry, 'import')
    if (!fields) continue
    seenAuditIds.add(entry.id)
    if (action === 'ban') bannedTargets.add(entry.targetId)
    toInsert.push(fields)
  }

  const banList = [...args.bans].sort((a, b) => compareIds(a.userId, b.userId))
  for (const ban of banList) {
    if (bannedTargets.has(ban.userId)) {
      skippedExisting++
      continue
    }
    if (isBotAutomationReason(ban.reason)) {
      skippedBot++
      continue
    }
    bannedTargets.add(ban.userId)
    toInsert.push({
      guild_id: guildId,
      action_type: 'ban',
      target_id: ban.userId,
      target_tag: ban.username ?? ban.userId,
      moderator_id: UNKNOWN_MODERATOR_ID,
      moderator_tag: 'Unknown',
      reason: ban.reason?.trim() || NO_REASON,
      created_at_ms: UNKNOWN_DATE_MS,
      source: 'import',
      audit_entry_id: null,
    })
  }

  return { toInsert, skippedExisting, skippedBot }
}

export type MatcherDeps = {
  fetchEntries: (guildId: string, action: CaseAction) => Promise<AuditEntryLike[]>
  onMatch: (guildId: string, action: CaseAction, entry: AuditEntryLike) => void | Promise<void>
  onError?: (err: unknown) => void
  schedule?: (fn: () => void, ms: number) => void
  now?: () => number
  intervalMs?: number
  attempts?: number
  maxSkewMs?: number
}

type Waiting = { addedAt: number; attemptsLeft: number }

// pairs gateway events (a member was banned or left) with the audit log entry that says who
// did it. the entry can lag the event, so it retries a few times, and ids that arrive close
// together are resolved with a single fetch per tick
export class AuditMatcher {
  private pending = new Map<string, Map<string, Waiting>>()
  private armed = new Set<string>()
  private readonly schedule: (fn: () => void, ms: number) => void
  private readonly now: () => number
  private readonly intervalMs: number
  private readonly attempts: number
  private readonly maxSkewMs: number

  constructor(private deps: MatcherDeps) {
    this.schedule = deps.schedule ?? ((fn, ms) => void setTimeout(fn, ms))
    this.now = deps.now ?? Date.now
    this.intervalMs = deps.intervalMs ?? 1500
    this.attempts = deps.attempts ?? 3
    this.maxSkewMs = deps.maxSkewMs ?? 30_000
  }

  add(guildId: string, action: CaseAction, targetId: string): void {
    const key = `${guildId}:${action}`
    const waiting = this.pending.get(key) ?? new Map<string, Waiting>()
    waiting.set(targetId, { addedAt: this.now(), attemptsLeft: this.attempts })
    this.pending.set(key, waiting)
    this.arm(guildId, action)
  }

  private arm(guildId: string, action: CaseAction): void {
    const key = `${guildId}:${action}`
    if (this.armed.has(key)) return
    this.armed.add(key)
    this.schedule(() => {
      void this.tick(guildId, action)
    }, this.intervalMs)
  }

  async tick(guildId: string, action: CaseAction): Promise<void> {
    const key = `${guildId}:${action}`
    this.armed.delete(key)
    const waiting = this.pending.get(key)
    if (!waiting || waiting.size === 0) {
      this.pending.delete(key)
      return
    }

    let entries: AuditEntryLike[] = []
    try {
      entries = await this.deps.fetchEntries(guildId, action)
    } catch (err) {
      this.deps.onError?.(err)
    }

    for (const [targetId, info] of [...waiting]) {
      const match = entries
        .filter((e) => e.targetId === targetId && e.createdTimestamp >= info.addedAt - this.maxSkewMs)
        .sort((a, b) => b.createdTimestamp - a.createdTimestamp)[0]
      if (match) {
        waiting.delete(targetId)
        try {
          await this.deps.onMatch(guildId, action, match)
        } catch (err) {
          this.deps.onError?.(err)
        }
        continue
      }
      info.attemptsLeft--
      if (info.attemptsLeft <= 0) waiting.delete(targetId)
    }

    if (waiting.size > 0) this.arm(guildId, action)
    else this.pending.delete(key)
  }
}