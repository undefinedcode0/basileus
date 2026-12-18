import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isLogCategory, type LogCategory } from './logging.js'
import type { WordEdit, WordList } from './wordops.js'
import type { CaseQuery } from './casesview.js'
import type { TranscriptQuery } from './transcriptsview.js'
import type { ActionRequest } from './modactions.js'
import type { AccessEdit, AccessEntry } from './accesslist.js'

const TOGGLES = {
  antiscam: 'antiscam_enabled',
  wordFilter: 'word_filter_enabled',
  inviteFilter: 'invite_filter_enabled',
  adFilter: 'ad_filter_enabled',
  spamGuard: 'spam_filter_enabled',
  linkFilter: 'link_filter_enabled',
} as const

const ACTIONS = ['ban', 'kick', 'alert_only'] as const
const SNOWFLAKE = /^\d{17,20}$/
const MAX_BODY = 2048
const MAX_GUILD_IDS = 200
export const MIN_SECRET_LENGTH = 32

type Toggle = keyof typeof TOGGLES
export type Action = (typeof ACTIONS)[number]
export type DashboardColumns = Record<(typeof TOGGLES)[Toggle], number> & { antiscam_action: Action }
export type DashboardSettings = Record<Toggle, boolean> & { antiscamAction: Action }
export type GuildSummary = { id: string; name: string; icon: string | null }
export type Role = 'manager' | 'listed'
export type Manager = { guild: GuildSummary; username: string; role: Role }
export type Change = { name: keyof DashboardSettings; from: string; to: string }

export type LogKey = LogCategory | 'default'
export type LogConfig = { channels: { id: string; name: string }[]; logs: Record<LogKey, string | null> }

export type DashboardDeps = {
  requestAction(guildId: string, userId: string, request: ActionRequest): Promise<string | null>
  getTranscripts(guildId: string, userId: string, query: TranscriptQuery): Promise<unknown>
  setTranscripts(guildId: string, userId: string, username: string, enabled: boolean): Promise<void>
  getCases(guildId: string, userId: string, query: CaseQuery): unknown
  getWords(guildId: string): WordList
  editWords(guildId: string, userId: string, username: string, edit: WordEdit): Promise<{ summary: string } | { problem: string }>
  getLogs(guildId: string, userId: string): Promise<LogConfig>
  setLog(guildId: string, userId: string, username: string, key: LogKey, channelId: string | null): Promise<string | null>
  secret: string
  manager(guildId: string, userId: string): Promise<Manager | null>
  listedGuilds(userId: string): string[]
  getAccess(guildId: string): AccessEntry[]
  editAccess(guildId: string, userId: string, username: string, edit: AccessEdit): Promise<{ summary: string } | { problem: string }>
  getSettings(guildId: string): DashboardColumns
  updateSettings(guildId: string, fields: Partial<DashboardColumns>): void
  logChange(guildId: string, userId: string, username: string, changes: Change[]): Promise<void>
  writesPerMinute?: number
  now?: () => number
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function toPublic(s: DashboardColumns): DashboardSettings {
  const toggles = Object.fromEntries(Object.entries(TOGGLES).map(([name, column]) => [name, !!s[column]]))
  return { ...(toggles as Record<Toggle, boolean>), antiscamAction: s.antiscam_action }
}

function parsePatch(body: unknown): Partial<DashboardColumns> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'expected an object')
  const fields: Partial<DashboardColumns> = {}
  for (const [name, value] of Object.entries(body)) {
    if (name === 'antiscamAction') {
      if (!ACTIONS.includes(value as Action)) throw new HttpError(400, 'bad antiscamAction')
      fields.antiscam_action = value as Action
    } else if (Object.hasOwn(TOGGLES, name)) {
      if (typeof value !== 'boolean') throw new HttpError(400, `${name} must be true or false`)
      fields[TOGGLES[name as Toggle]] = value ? 1 : 0
    } else {
      throw new HttpError(400, 'unknown setting')
    }
  }
  if (Object.keys(fields).length === 0) throw new HttpError(400, 'nothing to change')
  return fields
}

function parseLogPatch(body: unknown): { key: LogKey; channelId: string | null } {
  const { category, channelId, ...rest } = (body ?? {}) as Record<string, unknown>
  if (Object.keys(rest).length || typeof category !== 'string' || (category !== 'default' && !isLogCategory(category))) {
    throw new HttpError(400, 'bad category')
  }
  if (channelId === null && category !== 'default') return { key: category, channelId }
  if (typeof channelId !== 'string' || !SNOWFLAKE.test(channelId)) throw new HttpError(400, 'bad channelId')
  return { key: category as LogKey, channelId }
}

function parseWordEdit(body: unknown): WordEdit {
  const { add, label, remove, removeId, ...rest } = (body ?? {}) as Record<string, unknown>
  const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max
  const given = [add, remove, removeId].filter((v) => v !== undefined).length
  if (Object.keys(rest).length || given !== 1) throw new HttpError(400, 'bad word edit')
  if (text(add, 500) && text(label, 50)) return { add, label: label.trim() }
  if (text(remove, 500) && label === undefined) return { remove }
  if (Number.isSafeInteger(removeId) && label === undefined) return { removeId: removeId as number }
  throw new HttpError(400, 'words are limited to 500 characters and need a label up to 50')
}

function parseCaseQuery(params: URLSearchParams): CaseQuery {
  const read = (name: string, pattern: RegExp) => {
    const value = params.get(name)
    if (value && !pattern.test(value)) throw new HttpError(400, `bad ${name}`)
    return value || null
  }
  const day = (name: string) => {
    const value = read(name, /^\d{4}-\d{2}-\d{2}$/)
    if (!value) return null
    const ms = Date.parse(value)
    if (Number.isNaN(ms)) throw new HttpError(400, `bad ${name}`)
    return ms
  }
  const to = day('to')
  return {
    page: Number(read('page', /^\d{1,5}$/) ?? 0),
    member: read('member', SNOWFLAKE),
    moderator: read('moderator', SNOWFLAKE),
    action: read('action', /^(ban|kick)$/) as CaseQuery['action'],
    from: day('from'),
    to: to === null ? null : to + 86_400_000,
  }
}

function parseTranscriptQuery(params: URLSearchParams): TranscriptQuery {
  const id = params.get('id')
  const member = params.get('member')
  const page = params.get('page') ?? '0'
  if ((id && !/^\d{1,12}$/.test(id)) || (member && !SNOWFLAKE.test(member)) || !/^\d{1,5}$/.test(page)) {
    throw new HttpError(400, 'bad query')
  }
  return { id: id ? Number(id) : null, member: member || null, page: Number(page), log: params.get('log') === '1' }
}

function parseEnabled(body: unknown): boolean {
  const { enabled, ...rest } = (body ?? {}) as Record<string, unknown>
  if (typeof enabled !== 'boolean' || Object.keys(rest).length) throw new HttpError(400, 'bad body')
  return enabled
}

function parseAction(body: unknown): ActionRequest {
  const { action, targetId, reason, duration = null, ...rest } = (body ?? {}) as Record<string, unknown>
  if (
    Object.keys(rest).length ||
    (action !== 'warn' && action !== 'timeout' && action !== 'kick' && action !== 'ban') ||
    typeof targetId !== 'string' || !SNOWFLAKE.test(targetId) ||
    typeof reason !== 'string' || !reason.trim() || reason.length > 400 ||
    (duration !== null && (typeof duration !== 'string' || duration.length > 10))
  ) {
    throw new HttpError(400, 'need an action, a member id and a reason up to 400 characters')
  }
  return { action, targetId, reason: reason.trim(), duration }
}

function parseAccessEdit(body: unknown): AccessEdit {
  const { add, remove, ...rest } = (body ?? {}) as Record<string, unknown>
  const id = (v: unknown): v is string => typeof v === 'string' && SNOWFLAKE.test(v)
  if (Object.keys(rest).length) throw new HttpError(400, 'bad access edit')
  if (id(add) && remove === undefined) return { add }
  if (id(remove) && add === undefined) return { remove }
  throw new HttpError(400, 'need one user id to add or remove')
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'expected json')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, 'body too large')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'bad json')
  }
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const digest = (value: string) => createHash('sha256').update(value).digest()

export function createDashboardServer(deps: DashboardDeps) {
  if (deps.secret.length < MIN_SECRET_LENGTH) throw new Error('dashboard secret is too short')
  const expected = digest(`Bearer ${deps.secret}`)
  const now = deps.now ?? Date.now
  const limit = deps.writesPerMinute ?? 20
  const writes = new Map<string, number[]>()

  function takeWrite(userId: string) {
    const cutoff = now() - 60_000
    const recent = (writes.get(userId) ?? []).filter((t) => t > cutoff)
    if (recent.length >= limit) throw new HttpError(429, 'slow down')
    recent.push(now())
    writes.set(userId, recent)
  }

  async function route(req: IncomingMessage): Promise<unknown> {
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) throw new HttpError(401, 'unauthorized')
    const userId = String(req.headers['x-user-id'] ?? '')
    if (!SNOWFLAKE.test(userId)) throw new HttpError(400, 'bad user id')
    const url = new URL(req.url ?? '/', 'http://localhost')

    if (url.pathname === '/guilds' && req.method === 'GET') {
      const asked = (url.searchParams.get('ids') ?? '').split(',')
      const ids = [...new Set([...asked, ...deps.listedGuilds(userId)])].filter((id) => SNOWFLAKE.test(id))
      const found = await Promise.all(ids.slice(0, MAX_GUILD_IDS).map((id) => deps.manager(id, userId)))
      return { guilds: found.flatMap((m) => (m ? [{ ...m.guild, role: m.role }] : [])) }
    }

    const [, guildId, section] = /^\/guilds\/(\d{17,20})\/(settings|logs|words|cases|transcripts|actions|access)$/.exec(url.pathname) ?? []
    if (!guildId || (req.method !== 'GET' && req.method !== 'PATCH')) throw new HttpError(404, 'not found')

    if (section === 'cases' && req.method !== 'GET') throw new HttpError(404, 'not found')
    const caseQuery = section === 'cases' ? parseCaseQuery(url.searchParams) : null
    const transcriptQuery = section === 'transcripts' && req.method === 'GET' ? parseTranscriptQuery(url.searchParams) : null

    const body = req.method === 'PATCH' ? await readJson(req) : undefined
    const fields = body !== undefined && section === 'settings' ? parsePatch(body) : null
    const logPatch = body !== undefined && section === 'logs' ? parseLogPatch(body) : null
    const wordEdit = body !== undefined && section === 'words' ? parseWordEdit(body) : null
    const enabled = body !== undefined && section === 'transcripts' ? parseEnabled(body) : null
    if (section === 'actions' && req.method !== 'PATCH') throw new HttpError(404, 'not found')
    const actionRequest = body !== undefined && section === 'actions' ? parseAction(body) : null
    const accessEdit = body !== undefined && section === 'access' ? parseAccessEdit(body) : null
    if (body !== undefined) takeWrite(userId)
    // checked after the body is read, so a slow upload cannot outlive the permission
    const manager = await deps.manager(guildId, userId)
    if (!manager) throw new HttpError(404, 'not found')
    const mayManage = manager.role === 'manager'
    const managerOnly =
      section === 'settings' || section === 'words' || section === 'access' || (req.method === 'PATCH' && (section === 'logs' || section === 'transcripts'))
    if (managerOnly && !mayManage) throw new HttpError(403, 'only people with manage server can do that')
    if (section === 'access') {
      if (!accessEdit) return { users: deps.getAccess(guildId) }
      const result = await deps.editAccess(guildId, userId, manager.username, accessEdit)
      if ('problem' in result) throw new HttpError(400, result.problem)
      return { users: deps.getAccess(guildId), summary: result.summary }
    }
    if (actionRequest) {
      const problem = await deps.requestAction(guildId, userId, actionRequest)
      if (problem) throw new HttpError(400, problem)
      return { requested: true }
    }
    if (caseQuery) return deps.getCases(guildId, userId, caseQuery)
    if (section === 'transcripts') {
      if (enabled !== null) await deps.setTranscripts(guildId, userId, manager.username, enabled)
      const query = transcriptQuery ?? { id: null, member: null, page: 0 }
      const result = await deps.getTranscripts(guildId, userId, query)
      if (!result) throw new HttpError(404, 'not found')
      return result
    }
    if (section === 'words') {
      if (!wordEdit) return deps.getWords(guildId)
      const result = await deps.editWords(guildId, userId, manager.username, wordEdit)
      if ('problem' in result) throw new HttpError(400, result.problem)
      return { ...deps.getWords(guildId), summary: result.summary }
    }
    if (section === 'logs') {
      if (logPatch) {
        const problem = await deps.setLog(guildId, userId, manager.username, logPatch.key, logPatch.channelId)
        if (problem) throw new HttpError(400, problem)
      }
      const config = await deps.getLogs(guildId, userId)
      return mayManage ? config : { channels: config.channels, logs: {} }
    }
    if (!fields) return toPublic(deps.getSettings(guildId))

    const before = toPublic(deps.getSettings(guildId))
    deps.updateSettings(guildId, fields)
    const after = toPublic(deps.getSettings(guildId))
    const changes = (Object.keys(after) as Array<keyof DashboardSettings>)
      .filter((name) => before[name] !== after[name])
      .map((name) => ({ name, from: String(before[name]), to: String(after[name]) }))
    if (changes.length) {
      await deps
        .logChange(guildId, userId, manager.username, changes)
        .catch((err) => console.error('[dashboard] mod log failed:', err))
    }
    return after
  }

  const server = createServer((req, res) => {
    route(req).then(
      (body) => send(res, 200, body),
      (err) => {
        if (err instanceof HttpError) return send(res, err.status, { error: err.message })
        console.error('[dashboard] request failed:', err)
        send(res, 500, { error: 'internal error' })
      },
    )
  })
  server.requestTimeout = 10_000
  return server
}
