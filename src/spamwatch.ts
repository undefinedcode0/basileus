import { createHash } from 'node:crypto'

export const SPAM_WINDOW_MS = 60_000
export const SPAM_MIN_CHANNELS = 3

const MAX_TRACKED_PER_USER = 30
const SWEEP_EVERY = 500
const LONG_TEXT_MIN = 40
const LINK_RE = /https?:\/\/|www\.|discord\.gg\/|t\.me\//

export type SpamAttachment = { name: string; size: number }
export type SpamEntry = { channelId: string; messageId: string; at: number }
export type SpamHit = { entries: SpamEntry[]; channelIds: string[] }

export type SpamInput = {
  guildId: string
  userId: string
  channelId: string
  messageId: string
  content: string
  attachments?: SpamAttachment[]
  now: number
}

type Tracked = SpamEntry & { fingerprint: string }

export function normalizeForSpam(content: string): string {
  return content
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isSpamCandidate(normalized: string, attachments: SpamAttachment[]): boolean {
  return attachments.length > 0 || LINK_RE.test(normalized) || normalized.length >= LONG_TEXT_MIN
}

function fingerprintOf(normalized: string, attachments: SpamAttachment[]): string {
  const files = attachments.map((a) => `${a.name}:${a.size}`).sort().join(',')
  return createHash('sha1').update(normalized).update('\0').update(files).digest('hex')
}

export class SpamWatch {
  private byUser = new Map<string, Tracked[]>()
  private seen = 0

  constructor(
    private readonly windowMs = SPAM_WINDOW_MS,
    private readonly minChannels = SPAM_MIN_CHANNELS,
  ) {}

  get trackedUsers(): number {
    return this.byUser.size
  }

  record(input: SpamInput): SpamHit | null {
    const attachments = input.attachments ?? []
    const normalized = normalizeForSpam(input.content)
    if (!isSpamCandidate(normalized, attachments)) return null
    if (++this.seen % SWEEP_EVERY === 0) this.sweep(input.now)

    const key = `${input.guildId}:${input.userId}`
    const fingerprint = fingerprintOf(normalized, attachments)
    const live = (this.byUser.get(key) ?? []).filter((t) => input.now - t.at < this.windowMs)
    live.push({ fingerprint, channelId: input.channelId, messageId: input.messageId, at: input.now })
    if (live.length > MAX_TRACKED_PER_USER) live.splice(0, live.length - MAX_TRACKED_PER_USER)

    const matching = live.filter((t) => t.fingerprint === fingerprint)
    const channelIds = [...new Set(matching.map((t) => t.channelId))]
    if (channelIds.length < this.minChannels) {
      this.byUser.set(key, live)
      return null
    }

    const rest = live.filter((t) => t.fingerprint !== fingerprint)
    if (rest.length) this.byUser.set(key, rest)
    else this.byUser.delete(key)
    return { entries: matching.map(({ channelId, messageId, at }) => ({ channelId, messageId, at })), channelIds }
  }

  sweep(now: number): void {
    for (const [key, list] of this.byUser) {
      const live = list.filter((t) => now - t.at < this.windowMs)
      if (live.length) this.byUser.set(key, live)
      else this.byUser.delete(key)
    }
  }
}
