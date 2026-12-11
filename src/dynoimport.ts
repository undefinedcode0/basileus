import {
  NO_REASON,
  UNKNOWN_DATE_MS,
  UNKNOWN_MODERATOR_ID,
  type CaseAction,
  type ExistingCase,
  type ExternalCase,
} from './modsync.js'

export type DynoRow = {
  caseNumber: number | null
  action: string
  userId: string
  username: string
  moderator: string
  moderatorId: string | null
  reason: string
  createdAtMs: number
}

export type DynoLayout = 'moderator log' | 'warning log'
export type DynoParse = { rows: DynoRow[]; invalid: number; layout: DynoLayout; hasMorePages: boolean }
export type DynoParseResult = DynoParse | { error: string }

export type PlannedWarn = { user_id: string; moderator_id: string; reason: string; created_at_ms: number }
export type ExistingWarn = { user_id: string; reason: string; created_at_ms: number }

export type DynoPlan = {
  cases: ExternalCase[]
  warns: PlannedWarn[]
  skippedExisting: number
  skippedActions: Record<string, number>
  invalid: number
}

export const MAX_DYNO_ROWS = 5000
export const DYNO_AUDIT_PREFIX = 'dyno:'

type Field = 'time' | 'case' | 'action' | 'userId' | 'username' | 'moderator' | 'reason'

const MODERATOR_LOG_ORDER: Field[] = ['time', 'case', 'action', 'userId', 'username', 'moderator', 'reason']
const WARNING_LOG_ORDER: Field[] = ['time', 'userId', 'username', 'moderator', 'reason']

const HEADER_NAMES: Record<string, Field> = {
  time: 'time',
  date: 'time',
  timestamp: 'time',
  case: 'case',
  'case #': 'case',
  'case#': 'case',
  'case number': 'case',
  '#': 'case',
  action: 'action',
  type: 'action',
  'user id': 'userId',
  userid: 'userId',
  id: 'userId',
  username: 'username',
  user: 'username',
  name: 'username',
  moderator: 'moderator',
  mod: 'moderator',
  reason: 'reason',
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const TIME_RE =
  /([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp])\.?[Mm]\.?)?)?/

export type TimeZoneSpec = { kind: 'offset'; minutes: number } | { kind: 'iana'; name: string }

export function parseTimeZone(input: string): TimeZoneSpec | null {
  const t = input.trim()
  if (/^(utc|gmt|z)$/i.test(t)) return { kind: 'offset', minutes: 0 }
  const m = t.match(/^(?:utc|gmt)?\s*([+-])(\d{1,2})(?::?(\d{2}))?$/i)
  if (m) {
    const hours = Number(m[2])
    const minutes = Number(m[3] ?? 0)
    if (hours > 14 || minutes > 59) return null
    return { kind: 'offset', minutes: (m[1] === '-' ? -1 : 1) * (hours * 60 + minutes) }
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: t })
    return { kind: 'iana', name: t }
  } catch {
    return null
  }
}

function ianaOffsetMs(name: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: name,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return wall - Math.floor(at / 1000) * 1000
}

function wallToUtc(year: number, month: number, day: number, hour: number, minute: number, second: number, zone?: TimeZoneSpec): number {
  if (!zone) return new Date(year, month, day, hour, minute, second).getTime()
  const guess = Date.UTC(year, month, day, hour, minute, second)
  if (zone.kind === 'offset') return guess - zone.minutes * 60_000
  const first = guess - ianaOffsetMs(zone.name, guess)
  return guess - ianaOffsetMs(zone.name, first)
}

export function parseDynoTime(raw: string, zone?: TimeZoneSpec): number {
  const text = raw.replace(/…|\.{3}$/g, '').trim()
  if (!text) return UNKNOWN_DATE_MS

  const m = text.match(TIME_RE)
  if (m) {
    const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
    if (month >= 0) {
      const day = Number(m[2])
      const year = Number(m[3])
      let hour = m[4] === undefined ? 0 : Number(m[4])
      const minute = m[5] === undefined ? 0 : Number(m[5])
      const second = m[6] === undefined ? 0 : Number(m[6])
      if (m[7]) hour = (hour % 12) + (m[7].toLowerCase() === 'p' ? 12 : 0)
      const probe = new Date(Date.UTC(year, month, day))
      if (probe.getUTCMonth() === month && probe.getUTCDate() === day) return wallToUtc(year, month, day, hour, minute, second, zone)
    }
  }

  const iso = /^\d{4}-\d{2}-\d{2}/.test(text) ? Date.parse(text) : NaN
  return Number.isFinite(iso) ? iso : UNKNOWN_DATE_MS
}

function splitLine(line: string, delimiter: '\t' | ','): string[] {
  if (delimiter === '\t') return line.split('\t')

  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else quoted = false
      } else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      cells.push(cur)
      cur = ''
    } else cur += ch
  }
  cells.push(cur)
  return cells
}

function readHeader(cells: string[]): (Field | null)[] | null {
  const mapped = cells.map((c) => HEADER_NAMES[c.trim().toLowerCase()] ?? null)
  const known = mapped.filter((f): f is Field => f !== null)
  return known.length >= 4 && known.includes('userId') ? mapped : null
}

const cleanReason = (reason: string) => (/^no reason given\.?$/i.test(reason.trim()) ? '' : reason.trim())

const SNOWFLAKE = /^\d{17,20}$/

const asText = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

export function parseDynoJson(text: string, zone?: TimeZoneSpec): DynoParseResult {
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    return { error: 'That looks like JSON but I could not parse it. Save the response from the Network tab exactly as it is, without editing it.' }
  }

  const list = Array.isArray(data) ? data : data?.logs
  if (!Array.isArray(list)) return { error: 'I expected a "logs" list, like the response the Dyno dashboard loads for its moderator logs.' }
  if (list.length > MAX_DYNO_ROWS) return { error: `The file has more than ${MAX_DYNO_ROWS} entries. Split it and import the parts one at a time.` }

  const rows: DynoRow[] = []
  let invalid = 0
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') {
      invalid++
      continue
    }
    const userId = asText(entry.userId) || asText(entry.user?.id)
    if (!SNOWFLAKE.test(userId)) {
      invalid++
      continue
    }
    const modId = asText(entry.modId) || asText(entry.mod?.id)
    const caseNum = Number(asText(entry.caseNum))
    rows.push({
      caseNumber: Number.isInteger(caseNum) && caseNum > 0 ? caseNum : null,
      action: asText(entry.type).toLowerCase(),
      userId,
      username: asText(entry.user?.username),
      moderator: asText(entry.mod?.username),
      moderatorId: SNOWFLAKE.test(modId) ? modId : null,
      reason: cleanReason(asText(entry.reason)),
      createdAtMs: parseDynoTime(asText(entry.createdAt), zone),
    })
  }

  const layout: DynoLayout = rows.length > 0 && rows.every((r) => r.action === 'warn') ? 'warning log' : 'moderator log'
  const hasMorePages = !Array.isArray(data) && asText(data?.nextCursor) !== ''
  return { rows, invalid, layout, hasMorePages }
}

export function parseDynoLog(text: string, zone?: TimeZoneSpec): DynoParseResult {
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return parseDynoJson(trimmed, zone)

  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '')
  if (lines.length === 0) return { error: 'The file is empty.' }

  const delimiter: '\t' | ',' = lines[0].includes('\t') ? '\t' : ','
  const first = splitLine(lines[0], delimiter)
  const header = readHeader(first)

  let order: (Field | null)[]
  let layout: DynoLayout
  let body = lines
  if (header) {
    order = header
    layout = header.includes('action') ? 'moderator log' : 'warning log'
    body = lines.slice(1)
  } else if (first.length >= 7) {
    order = MODERATOR_LOG_ORDER
    layout = 'moderator log'
  } else if (first.length === 5) {
    order = WARNING_LOG_ORDER
    layout = 'warning log'
  } else {
    return {
      error:
        'I could not tell which columns this is. Expected the Dyno moderator log (Time, Case #, Action, User ID, Username, Moderator, Reason) or the warning log (Time, User ID, Username, Moderator, Reason), tab or comma separated, or the JSON the dashboard loads.',
    }
  }
  if (body.length > MAX_DYNO_ROWS) return { error: `The file has more than ${MAX_DYNO_ROWS} rows. Split it and import the parts one at a time.` }

  const indexOf = (f: Field) => order.indexOf(f)
  const lastIndex = order.length - 1
  const joiner = delimiter === ',' ? ',' : '\t'

  const rows: DynoRow[] = []
  let invalid = 0
  for (const line of body) {
    const cells = splitLine(line, delimiter)
    const get = (f: Field) => {
      const i = indexOf(f)
      if (i < 0) return ''
      if (i === lastIndex) return cells.slice(i).join(joiner).trim()
      return (cells[i] ?? '').trim()
    }

    const userId = get('userId')
    if (!/^\d{17,20}$/.test(userId)) {
      invalid++
      continue
    }
    const caseDigits = get('case').replace(/\D/g, '')
    rows.push({
      caseNumber: caseDigits ? Number(caseDigits) : null,
      action: layout === 'warning log' && indexOf('action') < 0 ? 'warn' : get('action').toLowerCase(),
      userId,
      username: get('username'),
      moderator: get('moderator'),
      moderatorId: null,
      reason: cleanReason(get('reason')),
      createdAtMs: parseDynoTime(get('time'), zone),
    })
  }
  return { rows, invalid, layout, hasMorePages: false }
}

export function describeDateRange(cases: ExternalCase[]): string | null {
  const dated = cases.filter((c) => c.created_at_ms > UNKNOWN_DATE_MS).sort((a, b) => a.created_at_ms - b.created_at_ms)
  if (dated.length === 0) return null
  const label = (c: ExternalCase) =>
    c.audit_entry_id?.startsWith(DYNO_AUDIT_PREFIX) ? `#${c.audit_entry_id.slice(DYNO_AUDIT_PREFIX.length)}` : 'a case without a number'
  const stamp = (c: ExternalCase) => `<t:${Math.floor(c.created_at_ms / 1000)}:f>`
  const oldest = dated[0]
  const newest = dated[dated.length - 1]
  return `Oldest: ${label(oldest)}, ${stamp(oldest)}\nNewest: ${label(newest)}, ${stamp(newest)}`
}

type MappedAction =
  | { kind: 'case'; action: CaseAction; tag: string | null }
  | { kind: 'warn' }
  | { kind: 'skip'; label: string }

export function mapDynoAction(action: string): MappedAction {
  const a = action.trim().toLowerCase()
  if (a === 'ban') return { kind: 'case', action: 'ban', tag: null }
  if (a === 'tempban' || a === 'temp ban') return { kind: 'case', action: 'ban', tag: 'tempban' }
  if (a === 'kick') return { kind: 'case', action: 'kick', tag: null }
  if (a === 'softban' || a === 'soft ban') return { kind: 'case', action: 'kick', tag: 'softban' }
  if (a === 'warn' || a === 'warning') return { kind: 'warn' }
  return { kind: 'skip', label: a || 'unknown' }
}

const tagFor = (row: DynoRow, extra: string | null) => {
  const parts = [row.caseNumber !== null ? `#${row.caseNumber}` : null, extra].filter(Boolean)
  return `[Dyno${parts.length ? ' ' + parts.join(', ') : ''}]`
}

export function planDynoImport(args: {
  guildId: string
  rows: DynoRow[]
  invalid: number
  existingCases: ExistingCase[]
  existingWarns: ExistingWarn[]
  now: number
}): DynoPlan {
  const seenAudit = new Set(args.existingCases.map((c) => c.audit_entry_id).filter((id): id is string => !!id))
  const bannedElsewhere = new Set(
    args.existingCases
      .filter((c) => c.action_type === 'ban' && !c.audit_entry_id?.startsWith(DYNO_AUDIT_PREFIX))
      .map((c) => c.target_id),
  )
  const seenWarns = new Set(args.existingWarns.map((w) => `${w.user_id}|${w.created_at_ms}|${w.reason}`))

  const plan: DynoPlan = { cases: [], warns: [], skippedExisting: 0, skippedActions: {}, invalid: args.invalid }

  const ordered = [...args.rows].sort(
    (a, b) => (a.caseNumber ?? Infinity) - (b.caseNumber ?? Infinity) || a.createdAtMs - b.createdAtMs,
  )

  for (const row of ordered) {
    const mapped = mapDynoAction(row.action)

    if (mapped.kind === 'skip') {
      plan.skippedActions[mapped.label] = (plan.skippedActions[mapped.label] ?? 0) + 1
      continue
    }

    if (mapped.kind === 'warn') {
      const created = row.createdAtMs || args.now
      const reason = `${tagFor(row, null)} ${row.reason || NO_REASON}${row.moderator ? ` (by ${row.moderator})` : ''}`
      const key = `${row.userId}|${created}|${reason}`
      if (seenWarns.has(key)) {
        plan.skippedExisting++
        continue
      }
      seenWarns.add(key)
      plan.warns.push({ user_id: row.userId, moderator_id: row.moderatorId ?? UNKNOWN_MODERATOR_ID, reason, created_at_ms: created })
      continue
    }

    const auditId = row.caseNumber !== null ? `${DYNO_AUDIT_PREFIX}${row.caseNumber}` : null
    if ((auditId && seenAudit.has(auditId)) || (mapped.action === 'ban' && bannedElsewhere.has(row.userId))) {
      plan.skippedExisting++
      continue
    }
    if (auditId) seenAudit.add(auditId)

    plan.cases.push({
      guild_id: args.guildId,
      action_type: mapped.action,
      target_id: row.userId,
      target_tag: row.username || row.userId,
      moderator_id: row.moderatorId ?? UNKNOWN_MODERATOR_ID,
      moderator_tag: row.moderator || row.moderatorId || 'Unknown',
      reason: `${tagFor(row, mapped.tag)} ${row.reason || NO_REASON}`,
      created_at_ms: row.createdAtMs,
      source: 'import',
      audit_entry_id: auditId,
    })
  }
  return plan
}
