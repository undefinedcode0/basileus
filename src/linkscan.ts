import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { domainToASCII } from 'node:url'

// only these hosts are ever fetched. a message can name any url it likes, so following
// arbitrary links would let anyone point the bot at whatever they want
export const SHORTENERS = new Set([
  'bit.ly', 'bitly.com', 't.co', 'tinyurl.com', 'goo.gl', 'is.gd', 'v.gd', 'cutt.ly', 'rb.gy', 'ow.ly', 'buff.ly',
  'shorturl.at', 't.ly', 'tiny.cc', 'rebrand.ly', 's.id', 'bit.do', 'clck.ru', 'lnkd.in', 'adf.ly', 'shorte.st',
  'bl.ink', 'gg.gg', 'u.to', 'ouo.io', 'tr.ee', 'x.co', 'qr.ae',
])

// links to these are fine for a brand new member to post. a server's own allow list adds to this
export const DEFAULT_ALLOWED = new Set(['tenor.com', 'giphy.com', 'discordapp.com', 'discordapp.net', 'discord.com'])

export type DomainLists = { block: Set<string>; allow: Set<string> }

export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase()
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  s = s.split(/[/?#]/, 1)[0] ?? ''
  s = s.replace(/^[^@]*@/, '').replace(/:\d+$/, '').replace(/\.$/, '').replace(/^www\./, '')
  if (!s || s.length > 253) return null
  const ascii = domainToASCII(s)
  if (!ascii) return null
  if (/^[\d.]+$/.test(ascii)) return null
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/.test(ascii)) return null
  return ascii
}

// walks up the labels, so a.b.evil.com is checked as a.b.evil.com, b.evil.com, then evil.com.
// "notevil.com" never matches "evil.com" because only whole labels are compared
export function hostInList(host: string, list: Set<string>): string | null {
  let h = host
  for (;;) {
    if (list.has(h)) return h
    const dot = h.indexOf('.')
    if (dot < 0) return null
    h = h.slice(dot + 1)
  }
}

export const isShortener = (host: string) => hostInList(host, SHORTENERS) !== null

export function deobfuscate(text: string): string {
  return text
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .replace(/[\u3002\uff0e\uff61]/g, '.')
    .replace(/\bhxxp(s?):\/\//gi, 'http$1://')
    .replace(/\s*[[({]\s*\.\s*[\])}]\s*/g, '.')
}

export type FoundLink = { url: URL; host: string; explicit: boolean }

const HOST_LIKE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/i

// explicit means the author wrote a scheme or www., so Discord will certainly show it as a link.
// a bare "something.tld" is only reported so it can be checked against the blocklist and the shorteners
export function extractLinks(content: string, max = 10): FoundLink[] {
  const out: FoundLink[] = []
  const seen = new Set<string>()
  for (const raw of deobfuscate(content).split(/[\s<>()[\]{}"'`|,;]+/)) {
    if (!raw) continue
    const token = raw.replace(/^[*_~]+|[*_~.!?:]+$/g, '')
    if (!token) continue

    let explicit = false
    let candidate: string
    if (/^https?:\/\//i.test(token)) {
      explicit = true
      candidate = token
    } else if (/^www\./i.test(token)) {
      explicit = true
      candidate = `https://${token}`
    } else {
      const hostPart = token.split(/[/?#]/, 1)[0] ?? ''
      if (hostPart.length > 253 || !HOST_LIKE.test(hostPart)) continue
      candidate = `https://${token}`
    }

    let url: URL
    try {
      url = new URL(candidate)
    } catch {
      continue
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
    const host = url.hostname.replace(/\.$/, '').toLowerCase()
    if (!host || seen.has(url.href)) continue
    seen.add(url.href)
    out.push({ url, host, explicit })
    if (out.length >= max) break
  }
  return out
}

export const defangUrl = (href: string) => href.replace(/^http/i, 'hxxp').replace(/\./g, '[.]')

// ---------------------------------------------------------------------------
// fetching shorteners safely
// ---------------------------------------------------------------------------

const unsafe = new net.BlockList()
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) unsafe.addSubnet(addr, prefix, 'ipv4')
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) unsafe.addSubnet(addr, prefix, 'ipv6')

// anything that is not clearly a public address is refused, including text that is not an address at all.
// IPv4-mapped IPv6 addresses are refused outright: a BlockList rule for them would also match every
// plain IPv4 address, and public DNS has no reason to hand them out
export function isBlockedAddress(address: string): boolean {
  const ip = (address.replace(/^\[|\]$/g, '').split('%')[0]) ?? ''
  const family = net.isIP(ip)
  if (family === 0) return true
  if (family === 6) {
    try {
      if (new URL(`http://[${ip}]/`).hostname.startsWith('[::ffff:')) return true
    } catch {
      return true
    }
  }
  return unsafe.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

// the address checked here is the one the socket connects to, so a hostname cannot resolve to
// something public for the check and something internal for the connection
export const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0)
    const list = addresses as dns.LookupAddress[]
    if (!list.length || list.some((a) => isBlockedAddress(a.address))) {
      const blocked: NodeJS.ErrnoException = new Error(`blocked address for ${hostname}`)
      blocked.code = 'EBLOCKED'
      return callback(blocked, '', 0)
    }
    if (options.all) return callback(null, list)
    callback(null, list[0]!.address, list[0]!.family)
  })
}

export type Hop = { status: number; location: string | null }
export type Requester = (url: URL) => Promise<Hop>

function attempt(url: URL, method: 'HEAD' | 'GET', timeoutMs: number): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        lookup: safeLookup,
        agent: false,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; link-check)', accept: '*/*' },
      },
      (res) => {
        const location = typeof res.headers.location === 'string' ? res.headers.location : null
        const status = res.statusCode ?? 0
        res.destroy()
        clearTimeout(timer)
        resolve({ status, location })
      },
    )
    const timer = setTimeout(() => req.destroy(new Error('timeout')), timeoutMs)
    req.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    req.end()
  })
}

// headers only, never the body. HEAD first, GET for the shorteners that refuse it
export function createRequester(timeoutMs = 3000): Requester {
  return async (url) => {
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && isBlockedAddress(host)) throw new Error('blocked address')
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
    if (port !== 80 && port !== 443) throw new Error('port not allowed')
    const head = await attempt(url, 'HEAD', timeoutMs)
    if (head.status >= 400 && !head.location) return attempt(url, 'GET', timeoutMs)
    return head
  }
}

export type UnwrapResult = { urls: string[]; hosts: string[]; error: string | null }

// follows a chain only while the current hop is itself a shortener. the final destination is
// read from the Location header and checked by the caller, never fetched
export async function unwrapShortener(
  start: URL,
  request: Requester,
  opts: { maxHops?: number; budgetMs?: number; now?: () => number } = {},
): Promise<UnwrapResult> {
  const maxHops = opts.maxHops ?? 5
  const now = opts.now ?? Date.now
  const deadline = now() + (opts.budgetMs ?? 6000)
  const urls = [start.href]
  const hosts = [start.hostname]
  let current = start
  for (let hop = 0; hop < maxHops; hop++) {
    if (!isShortener(current.hostname)) break
    if (now() > deadline) return { urls, hosts, error: 'time budget used up' }
    let res: Hop
    try {
      res = await request(current)
    } catch (err) {
      return { urls, hosts, error: err instanceof Error ? err.message : String(err) }
    }
    if (res.status < 300 || res.status >= 400 || !res.location) break
    let next: URL
    try {
      next = new URL(res.location, current)
    } catch {
      break
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') break
    urls.push(next.href)
    hosts.push(next.hostname.replace(/\.$/, '').toLowerCase())
    current = next
  }
  return { urls, hosts, error: null }
}

class Limiter {
  private active = 0
  private waiters: Array<() => void> = []
  constructor(private max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiters.push(resolve))
    else this.active++
    try {
      return await fn()
    } finally {
      const next = this.waiters.shift()
      if (next) next()
      else this.active--
    }
  }
}

export function createUnwrapper(
  request: Requester,
  opts: { ttlMs?: number; errorTtlMs?: number; maxEntries?: number; concurrency?: number; now?: () => number } = {},
) {
  const ttl = opts.ttlMs ?? 10 * 60_000
  const errorTtl = opts.errorTtlMs ?? 30_000
  const maxEntries = opts.maxEntries ?? 500
  const now = opts.now ?? Date.now
  const limiter = new Limiter(opts.concurrency ?? 4)
  const cache = new Map<string, { at: number; ttl: number; promise: Promise<UnwrapResult> }>()

  return (url: URL): Promise<UnwrapResult> => {
    const hit = cache.get(url.href)
    if (hit && now() - hit.at < hit.ttl) return hit.promise
    const promise = limiter.run(() => unwrapShortener(url, request, { now }))
    const entry = { at: now(), ttl, promise }
    cache.delete(url.href)
    cache.set(url.href, entry)
    if (cache.size > maxEntries) cache.delete(cache.keys().next().value as string)
    void promise.then((r) => {
      if (r.error) entry.ttl = errorTtl
    })
    return promise
  }
}

// ---------------------------------------------------------------------------
// the verdict
// ---------------------------------------------------------------------------

export type NewcomerReason = 'account' | 'member'

export type LinkVerdict =
  | { kind: 'blocked'; domain: string; link: string; via: string[] }
  | { kind: 'newcomer'; link: string; reason: NewcomerReason }

export async function scanLinks(input: {
  content: string
  lists: DomainLists
  unwrap: (url: URL) => Promise<UnwrapResult>
  newcomer: NewcomerReason | null
  maxUnwrap?: number
}): Promise<LinkVerdict | null> {
  const links = extractLinks(input.content)
  if (!links.length) return null

  for (const l of links) {
    const hit = hostInList(l.host, input.lists.block)
    if (hit) return { kind: 'blocked', domain: hit, link: l.url.href, via: [] }
  }

  const shortened = links.filter((l) => isShortener(l.host)).slice(0, input.maxUnwrap ?? 3)
  const results = await Promise.all(shortened.map((l) => input.unwrap(l.url)))
  for (const [i, result] of results.entries()) {
    for (const host of result.hosts.slice(1)) {
      const hit = hostInList(host, input.lists.block)
      if (hit) return { kind: 'blocked', domain: hit, link: shortened[i]!.url.href, via: result.urls }
    }
  }

  if (input.newcomer) {
    const allowed = (host: string) => hostInList(host, input.lists.allow) !== null || hostInList(host, DEFAULT_ALLOWED) !== null
    const offender = links.find((l) => (l.explicit || isShortener(l.host)) && !allowed(l.host))
    if (offender) return { kind: 'newcomer', link: offender.url.href, reason: input.newcomer }
  }
  return null
}
