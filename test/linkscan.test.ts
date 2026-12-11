import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  DEFAULT_ALLOWED,
  createRequester,
  createUnwrapper,
  defangUrl,
  deobfuscate,
  extractLinks,
  hostInList,
  isBlockedAddress,
  isShortener,
  normalizeDomain,
  safeLookup,
  scanLinks,
  unwrapShortener,
  type DomainLists,
  type Hop,
  type Requester,
  type UnwrapResult,
} from '../src/linkscan.js'

const lists = (block: string[] = [], allow: string[] = []): DomainLists => ({ block: new Set(block), allow: new Set(allow) })
const noUnwrap = async (url: URL): Promise<UnwrapResult> => ({ urls: [url.href], hosts: [url.hostname], error: null })

test('normalizeDomain accepts what an admin might paste and rejects what is not a domain', () => {
  assert.equal(normalizeDomain('Evil.COM'), 'evil.com')
  assert.equal(normalizeDomain('https://www.evil.com/path?x=1#y'), 'evil.com')
  assert.equal(normalizeDomain('http://user:pw@evil.com:8080/x'), 'evil.com')
  assert.equal(normalizeDomain('evil.com.'), 'evil.com')
  assert.equal(normalizeDomain('sub.evil.co.uk'), 'sub.evil.co.uk')
  assert.equal(normalizeDomain('bücher.example'), 'xn--bcher-kva.example')
  for (const bad of ['', 'evil', 'a b.com', '1.2.3.4', '999', 'http://', '-evil.com', 'evil..com', 'evil.c', `${'a'.repeat(64)}.com`]) {
    assert.equal(normalizeDomain(bad), null, bad)
  }
})

test('hostInList matches the domain and its subdomains, never a lookalike suffix', () => {
  const set = new Set(['evil.com'])
  assert.equal(hostInList('evil.com', set), 'evil.com')
  assert.equal(hostInList('login.evil.com', set), 'evil.com')
  assert.equal(hostInList('a.b.c.evil.com', set), 'evil.com')
  assert.equal(hostInList('notevil.com', set), null)
  assert.equal(hostInList('evil.com.attacker.net', set), null)
  assert.equal(hostInList('com', set), null)
})

test('shorteners are recognised by host, including subdomains', () => {
  assert.equal(isShortener('bit.ly'), true)
  assert.equal(isShortener('www.bit.ly'), true)
  assert.equal(isShortener('notbit.ly'), false)
  assert.equal(isShortener('example.com'), false)
})

test('extractLinks finds schemes, www, bare hosts and markdown links', () => {
  const found = extractLinks('go to https://evil.com/a, or www.other.org/x or bit.ly/abc and [click](http://masked.net/p) **bold.io**')
  assert.deepEqual(found.map((l) => [l.host, l.explicit]), [
    ['evil.com', true],
    ['www.other.org', true],
    ['bit.ly', false],
    ['masked.net', true],
    ['bold.io', false],
  ])
})

test('extractLinks undoes common obfuscation', () => {
  assert.equal(extractLinks('hxxps://evil[.]com/x')[0]?.host, 'evil.com')
  assert.equal(extractLinks('https://evil(.)com')[0]?.host, 'evil.com')
  assert.equal(extractLinks('https://evil\u3002com')[0]?.host, 'evil.com')
  assert.equal(extractLinks('https://ev\u200bil.com')[0]?.host, 'evil.com')
  assert.equal(deobfuscate('hxxp://a[.]b'), 'http://a.b')
})

test('extractLinks reads the real host when a url hides behind credentials', () => {
  assert.equal(extractLinks('https://discord.com@evil.com/gift')[0]?.host, 'evil.com')
  assert.equal(extractLinks('https://discord.com.evil.com/gift')[0]?.host, 'discord.com.evil.com')
})

test('extractLinks trims trailing punctuation and ignores things that are not links', () => {
  assert.equal(extractLinks('see https://evil.com/path.')[0]?.url.href, 'https://evil.com/path')
  assert.equal(extractLinks('wow (https://evil.com)!')[0]?.host, 'evil.com')
  assert.deepEqual(extractLinks('e.g. this, i.e. that, 3.14, v1.2, hello world, ftp://x.com, mailto:a@b.com'), [])
})

test('extractLinks dedupes and caps how many it reports', () => {
  assert.equal(extractLinks('https://a.com https://a.com').length, 1)
  const many = Array.from({ length: 30 }, (_, i) => `https://s${i}.com`).join(' ')
  assert.equal(extractLinks(many).length, 10)
  assert.equal(extractLinks(many, 3).length, 3)
})

test('extractLinks stays fast on hostile input', () => {
  const started = Date.now()
  extractLinks('a'.repeat(4000))
  extractLinks('a.'.repeat(2000))
  extractLinks(`${'a-'.repeat(2000)}.com`)
  extractLinks('http://' + '['.repeat(2000))
  assert.ok(Date.now() - started < 500)
})

test('defangUrl makes a link unclickable and still readable', () => {
  assert.equal(defangUrl('https://evil.com/a.b'), 'hxxps://evil[.]com/a[.]b')
})

test('isBlockedAddress refuses private, loopback, link-local and mapped addresses, and allows public ones', () => {
  for (const a of [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '198.18.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1',
    '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:127.0.0.1', '::FFFF:8.8.8.8', '[::1]', 'not an address', '',
  ]) assert.equal(isBlockedAddress(a), true, a)
  for (const a of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isBlockedAddress(a), false, a)
  }
})

test('safeLookup refuses a name that resolves to a loopback address', async () => {
  const result = await new Promise<{ err: NodeJS.ErrnoException | null }>((resolve) => {
    safeLookup('localhost', {}, (err) => resolve({ err }))
  })
  assert.equal(result.err?.code, 'EBLOCKED')
})

test('the real requester refuses internal targets before any connection is made', async () => {
  let hits = 0
  const server = http.createServer((_req, res) => {
    hits++
    res.writeHead(302, { location: 'https://evil.com' }).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const request = createRequester(1000)
  try {
    await assert.rejects(request(new URL(`http://127.0.0.1:${port}/`)), /blocked address|port not allowed/)
    await assert.rejects(request(new URL('http://127.0.0.1/')), /blocked address/)
    await assert.rejects(request(new URL('http://[::1]/')), /blocked address/)
    await assert.rejects(request(new URL('http://169.254.169.254/latest/meta-data/')), /blocked address/)
    await assert.rejects(request(new URL('http://example.com:8080/')), /port not allowed/)
    await assert.rejects(request(new URL(`http://localhost:80/`)), /EBLOCKED|blocked address|ECONNREFUSED/)
    assert.equal(hits, 0)
  } finally {
    server.close()
  }
})

function scripted(table: Record<string, Hop | Error>): { request: Requester; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    request: async (url) => {
      calls.push(url.href)
      const entry = table[url.href]
      if (!entry) throw new Error(`unexpected request to ${url.href}`)
      if (entry instanceof Error) throw entry
      return entry
    },
  }
}

test('unwrapShortener follows shorteners but never fetches the destination', async () => {
  const { request, calls } = scripted({
    'https://bit.ly/x': { status: 301, location: 'https://tinyurl.com/y' },
    'https://tinyurl.com/y': { status: 302, location: 'https://evil.com/steal' },
  })
  const result = await unwrapShortener(new URL('https://bit.ly/x'), request)
  assert.deepEqual(result.hosts, ['bit.ly', 'tinyurl.com', 'evil.com'])
  assert.deepEqual(calls, ['https://bit.ly/x', 'https://tinyurl.com/y'])
  assert.equal(result.error, null)
})

test('unwrapShortener resolves relative locations and stops on non-redirects and odd schemes', async () => {
  const relative = scripted({ 'https://bit.ly/a': { status: 301, location: '/b' }, 'https://bit.ly/b': { status: 200, location: null } })
  assert.deepEqual((await unwrapShortener(new URL('https://bit.ly/a'), relative.request)).hosts, ['bit.ly', 'bit.ly'])

  const odd = scripted({ 'https://bit.ly/a': { status: 301, location: 'javascript:alert(1)' } })
  assert.deepEqual((await unwrapShortener(new URL('https://bit.ly/a'), odd.request)).hosts, ['bit.ly'])

  const missing = scripted({ 'https://bit.ly/a': { status: 302, location: null } })
  assert.deepEqual((await unwrapShortener(new URL('https://bit.ly/a'), missing.request)).hosts, ['bit.ly'])
})

test('unwrapShortener never fetches a url that is not a shortener', async () => {
  const { request, calls } = scripted({})
  const result = await unwrapShortener(new URL('https://example.com/x'), request)
  assert.deepEqual(calls, [])
  assert.deepEqual(result.hosts, ['example.com'])
})

test('unwrapShortener stops at the hop limit and reports errors without throwing', async () => {
  const loop = scripted({ 'https://bit.ly/a': { status: 301, location: 'https://bit.ly/a' } })
  const looped = await unwrapShortener(new URL('https://bit.ly/a'), loop.request, { maxHops: 3 })
  assert.equal(loop.calls.length, 3)
  assert.equal(looped.hosts.length, 4)

  const failing = scripted({ 'https://bit.ly/a': new Error('boom') })
  const failed = await unwrapShortener(new URL('https://bit.ly/a'), failing.request)
  assert.equal(failed.error, 'boom')
  assert.deepEqual(failed.hosts, ['bit.ly'])
})

test('unwrapShortener gives up once the time budget is spent', async () => {
  let clock = 0
  const slow: Requester = async () => {
    clock += 4000
    return { status: 301, location: 'https://bit.ly/next' }
  }
  const result = await unwrapShortener(new URL('https://bit.ly/a'), slow, { budgetMs: 6000, now: () => clock })
  assert.equal(result.error, 'time budget used up')
})

test('the unwrapper caches results, shares in-flight lookups, and retries errors sooner', async () => {
  let calls = 0
  let clock = 0
  const request: Requester = async () => {
    calls++
    return { status: 200, location: null }
  }
  const unwrap = createUnwrapper(request, { now: () => clock, ttlMs: 1000, errorTtlMs: 10 })
  const url = new URL('https://bit.ly/a')
  await Promise.all([unwrap(url), unwrap(url), unwrap(url)])
  assert.equal(calls, 1)
  await unwrap(url)
  assert.equal(calls, 1)
  clock += 1001
  await unwrap(url)
  assert.equal(calls, 2)

  let failures = 0
  const flaky = createUnwrapper(async () => {
    failures++
    throw new Error('down')
  }, { now: () => clock, ttlMs: 100_000, errorTtlMs: 10 })
  const bad = new URL('https://bit.ly/bad')
  await flaky(bad)
  await flaky(bad)
  assert.equal(failures, 1)
  clock += 11
  await flaky(bad)
  assert.equal(failures, 2)
})

test('the unwrapper limits concurrent fetches and bounds its cache', async () => {
  let active = 0
  let peak = 0
  const request: Requester = async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise((r) => setTimeout(r, 5))
    active--
    return { status: 200, location: null }
  }
  const unwrap = createUnwrapper(request, { concurrency: 2 })
  await Promise.all(Array.from({ length: 8 }, (_, i) => unwrap(new URL(`https://bit.ly/${i}`))))
  assert.equal(peak, 2)

  let calls = 0
  const small = createUnwrapper(async () => { calls++; return { status: 200, location: null } }, { maxEntries: 2 })
  for (const p of ['a', 'b', 'c']) await small(new URL(`https://bit.ly/${p}`))
  await small(new URL('https://bit.ly/a'))
  assert.equal(calls, 4, 'the oldest entry was evicted')
})

test('a direct blocklist hit wins, subdomains included', async () => {
  const v = await scanLinks({ content: 'free nitro https://login.evil.com/x', lists: lists(['evil.com']), unwrap: noUnwrap, newcomer: null })
  assert.deepEqual(v, { kind: 'blocked', domain: 'evil.com', link: 'https://login.evil.com/x', via: [] })
})

test('a bare blocked domain with no scheme is caught too', async () => {
  const v = await scanLinks({ content: 'evil.com/gift', lists: lists(['evil.com']), unwrap: noUnwrap, newcomer: null })
  assert.equal(v?.kind, 'blocked')
})

test('a blocked destination behind a shortener is caught and reports the chain', async () => {
  const unwrap = async (): Promise<UnwrapResult> => ({ urls: ['https://bit.ly/x', 'https://evil.com/y'], hosts: ['bit.ly', 'evil.com'], error: null })
  const v = await scanLinks({ content: 'look: bit.ly/x', lists: lists(['evil.com']), unwrap, newcomer: null })
  assert.deepEqual(v, { kind: 'blocked', domain: 'evil.com', link: 'https://bit.ly/x', via: ['https://bit.ly/x', 'https://evil.com/y'] })
})

test('a shortener that cannot be resolved is left alone', async () => {
  const unwrap = async (): Promise<UnwrapResult> => ({ urls: ['https://bit.ly/x'], hosts: ['bit.ly'], error: 'timeout' })
  assert.equal(await scanLinks({ content: 'https://bit.ly/x', lists: lists(['evil.com']), unwrap, newcomer: null }), null)
})

test('only the first few shorteners in a message are fetched', async () => {
  const seen: string[] = []
  const unwrap = async (url: URL): Promise<UnwrapResult> => {
    seen.push(url.href)
    return { urls: [url.href], hosts: [url.hostname], error: null }
  }
  await scanLinks({ content: 'bit.ly/1 bit.ly/2 bit.ly/3 bit.ly/4 bit.ly/5', lists: lists(), unwrap, newcomer: null })
  assert.equal(seen.length, 3)
})

test('a newcomer cannot post a link, but gifs and the server allow list are fine', async () => {
  const args = { unwrap: noUnwrap, newcomer: 'member' as const }
  const v = await scanLinks({ content: 'check https://example.com/x', lists: lists(), ...args })
  assert.deepEqual(v, { kind: 'newcomer', link: 'https://example.com/x', reason: 'member' })
  assert.equal(await scanLinks({ content: 'https://tenor.com/view/x', lists: lists(), ...args }), null)
  assert.equal(await scanLinks({ content: 'https://media.giphy.com/a.gif', lists: lists(), ...args }), null)
  assert.equal(await scanLinks({ content: 'https://cdn.discordapp.com/attachments/1/2/a.png', lists: lists(), ...args }), null)
  assert.equal(await scanLinks({ content: 'https://docs.example.com/x', lists: lists([], ['example.com']), ...args }), null)
})

test('a newcomer can still type something that merely looks like a domain', async () => {
  const v = await scanLinks({ content: 'i use node.js and python.org is neat', lists: lists(), unwrap: noUnwrap, newcomer: 'account' })
  assert.equal(v, null)
})

test('a newcomer posting a bare shortener is stopped, a normal member is not', async () => {
  assert.equal((await scanLinks({ content: 'bit.ly/x', lists: lists(), unwrap: noUnwrap, newcomer: 'account' }))?.kind, 'newcomer')
  assert.equal(await scanLinks({ content: 'https://example.com', lists: lists(), unwrap: noUnwrap, newcomer: null }), null)
})

test('the blocklist beats both the newcomer rule and the allow list', async () => {
  const v = await scanLinks({ content: 'https://tenor.com/x', lists: lists(['tenor.com'], ['tenor.com']), unwrap: noUnwrap, newcomer: 'member' })
  assert.equal(v?.kind, 'blocked')
})

test('a message with no links gets no verdict', async () => {
  assert.equal(await scanLinks({ content: 'hello there', lists: lists(['evil.com']), unwrap: noUnwrap, newcomer: 'member' }), null)
  assert.equal(DEFAULT_ALLOWED.has('tenor.com'), true)
})
