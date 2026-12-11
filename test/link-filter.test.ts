import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { initDb } from '../src/db.js'
import { LINK_DOMAINS_PER_PAGE, MAX_LINK_DOMAINS, linkFilterCommand } from '../src/commands.js'

import { botSource, handlerSource } from './helpers/source.js'
import { quoteBlock } from '../src/messagehelpers.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

function between(start: string, end: string): string {
  const from = src.indexOf(start)
  assert.ok(from >= 0, `expected index.ts to contain: ${start}`)
  const to = src.indexOf(end, from)
  assert.ok(to > from, `expected ${end} after ${start}`)
  return src.slice(from, to)
}

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'basil-links-'))
  return { dir, file: path.join(dir, 'data.sqlite') }
}

const domain = (guild: string, d: string, kind: 'block' | 'allow', at = 1) =>
  ({ guild_id: guild, domain: d, kind, added_by: 'mod', created_at_ms: at })

test('the link filter is off by default, with a day and ten minute newcomer limit', () => {
  const { dir, file } = tmpDb()
  const s = initDb(file).getGuildSettings('g')
  assert.equal(s.link_filter_enabled, 0)
  assert.equal(s.link_new_account_hours, 24)
  assert.equal(s.link_new_member_minutes, 10)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('adding a domain again with the other kind moves it between the lists', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  d.upsertLinkDomain.run(domain('g', 'evil.com', 'block'))
  d.upsertLinkDomain.run(domain('g', 'evil.com', 'allow', 2))
  assert.deepEqual(d.listLinkDomains.all('g'), [{ domain: 'evil.com', kind: 'allow', added_by: 'mod', created_at_ms: 2 }])
  assert.equal((d.countLinkDomains.get('g') as { count: number }).count, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('domain lists are per server, sorted, and removable', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  d.upsertLinkDomain.run(domain('g1', 'b.com', 'block'))
  d.upsertLinkDomain.run(domain('g1', 'a.com', 'allow'))
  d.upsertLinkDomain.run(domain('g2', 'c.com', 'block'))
  assert.deepEqual((d.listLinkDomains.all('g1') as Array<{ domain: string }>).map((r) => r.domain), ['a.com', 'b.com'])
  assert.equal(d.deleteLinkDomain.run('g2', 'a.com').changes, 0)
  assert.equal(d.deleteLinkDomain.run('g1', 'a.com').changes, 1)
  assert.equal(d.getLinkDomain.get('g1', 'a.com'), undefined)
  assert.deepEqual(d.getLinkDomain.get('g1', 'b.com'), { kind: 'block' })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the table only accepts the two kinds', () => {
  const { dir, file } = tmpDb()
  const d = initDb(file)
  assert.throws(() => d.upsertLinkDomain.run(domain('g', 'x.com', 'maybe' as 'block')), /CHECK/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a v9 database upgrades to the latest schema with a backup and gains the link filter', () => {
  const { dir, file } = tmpDb()
  const first = initDb(file)
  first.updateGuildSettings('g', { log_channel_id: 'c1' })
  const raw = new Database(file)
  raw.exec('DROP TABLE link_domains')
  for (const col of ['link_filter_enabled', 'link_new_account_hours', 'link_new_member_minutes']) {
    raw.exec(`ALTER TABLE guild_settings DROP COLUMN ${col}`)
  }
  raw.pragma('user_version = 9')
  raw.close()
  const upgraded = initDb(file)
  assert.equal(upgraded.getGuildSettings('g').log_channel_id, 'c1')
  assert.equal(upgraded.getGuildSettings('g').link_new_account_hours, 24)
  upgraded.upsertLinkDomain.run(domain('g', 'evil.com', 'block'))
  assert.equal((upgraded.countLinkDomains.get('g') as { count: number }).count, 1)
  assert.ok(fs.readdirSync(dir).some((f) => /premigrate-v9-to-v\d+/.test(f)))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('/linkfilter needs Manage Server, and every option stays inside the limits', () => {
  const json = linkFilterCommand.toJSON() as any
  assert.equal(json.default_member_permissions, String(1n << 5n), 'Manage Server')
  const subs = new Map<string, any>(json.options.map((o: any) => [o.name, o]))
  assert.deepEqual([...subs.keys()], ['settings', 'block', 'allow', 'remove', 'list'])
  assert.deepEqual(
    subs.get('settings').options.map((o: any) => [o.name, o.type, !!o.required, o.min_value, o.max_value]),
    [['enabled', 5, true, undefined, undefined], ['new_account_hours', 4, false, 0, 720], ['new_member_minutes', 4, false, 0, 1440]],
  )
  for (const name of ['block', 'allow', 'remove']) {
    assert.deepEqual(subs.get(name).options.map((o: any) => [o.name, o.type, o.required, o.max_length]), [['domain', 3, true, 253]], name)
  }
  assert.deepEqual(subs.get('list').options[0].choices.map((c: any) => c.value), ['block', 'allow'])
  for (const sub of subs.values()) {
    assert.ok(sub.description.length <= 100, sub.name)
    for (const o of sub.options) assert.ok(o.description.length <= 100, `${sub.name}.${o.name}`)
  }
})

test('a page of the domain list fits inside one embed description', () => {
  assert.ok(LINK_DOMAINS_PER_PAGE * (150 + 20) <= 4096)
  assert.ok(MAX_LINK_DOMAINS >= LINK_DOMAINS_PER_PAGE)
})

test('the link filter runs after the word filter and before the spam guard, and stops the pipeline when it acts', () => {
  const scan = after('async function scanMessage', 400)
  const word = scan.indexOf('handleWordFilter')
  const link = scan.indexOf('if (await handleLinkScam(msg, settings)) return')
  const spam = scan.indexOf('handleSpamWatch')
  assert.ok(word >= 0 && link > word && spam > link)
})

test('an edited message goes through the same scan, so a link edited in later is caught, and nothing scans edits a second time', () => {
  assert.match(after("client.on('messageUpdate'", 3000), /scanMessage\(fullNewMsg, settings\)/)
  assert.equal(src.split("client.on('messageUpdate'").length - 1, 1, 'one edit listener, so an edit is never handled twice')
  assert.ok(after('async function scanMessage', 500).includes('handleLinkScam'))
})

test('the link filter skips moderators and exempt channels, and does nothing while it is off', () => {
  const block = between('async function handleLinkScam', 'function isAutomodExempt')
  assert.ok(block.indexOf('link_filter_enabled') >= 0 && block.indexOf('link_filter_enabled') < block.indexOf('scanLinks('))
  assert.ok(block.includes('isAutomodExempt(member)'))
  assert.ok(block.includes("isChannelExempt(getAutomodExemptions(msg.guild.id), 'links'"))
})

test('only a blocked domain gets a timeout, a newcomer link is just removed with a notice', () => {
  const block = between('async function handleLinkScam', 'function isAutomodExempt')
  const blocked = block.slice(block.indexOf("verdict.kind === 'blocked'"), block.indexOf('const why ='))
  assert.ok(blocked.includes('.timeout('))
  const newcomer = block.slice(block.indexOf('const why ='))
  assert.ok(!newcomer.includes('.timeout('))
  assert.ok(newcomer.includes('.send('))
})

test('links are defanged before they reach a log channel', () => {
  const block = between('async function handleLinkScam', 'function isAutomodExempt')
  assert.ok(block.includes('defangUrl(verdict.link)'))
  assert.ok(block.includes('defangUrl(verdict.domain)'))
  assert.ok(block.includes('defangUrl(u)'))
  assert.ok(block.includes('quoteBlock(content)'))
  assert.ok(!/value: content[,\s}]/.test(block), 'the raw message is never logged as plain text')
})

test('quoteBlock defangs links, neutralises code fences and clips what it quotes', () => {
  const quoted = quoteBlock('free nitro https://evil.example/x and http://also.bad ```break out```')
  assert.ok(quoted.startsWith('```') && quoted.endsWith('```'))
  const inner = quoted.slice(3, -3)
  assert.ok(!/https?:\/\//i.test(inner), 'no live link survives')
  assert.ok(inner.includes('hxxps://evil.example/x') && inner.includes('hxxp://also.bad'))
  assert.ok(!inner.includes('```'), 'the text cannot close its own code block')
  assert.ok(quoteBlock('a'.repeat(5000), 100).length <= 100 + 6)
})

test('every change to the domain lists refreshes the per-server cache', () => {
  const block = handlerSource('linkfilter')
  assert.equal(block.split('linkListCache.delete(guild.id)').length - 1, 2, 'block/allow and remove')
  assert.ok(block.indexOf('linkListCache.delete') > block.indexOf('upsertLinkDomain.run'))
})

test('/linkfilter checks Manage Server first and replies only to the moderator', () => {
  const block = handlerSource('linkfilter')
  assert.ok(block.indexOf('ManageGuild') >= 0 && block.indexOf('ManageGuild') < block.indexOf('const sub ='))
  const replies = block.split('interaction.reply(').length - 1
  assert.ok(replies >= 8)
  assert.equal(block.split('MessageFlags.Ephemeral').length - 1, replies)
})

test('domains are normalized before they are stored and the list size is capped', () => {
  const block = handlerSource('linkfilter')
  assert.ok(block.includes("normalizeDomain(interaction.options.getString('domain', true))"))
  assert.ok(block.includes('MAX_LINK_DOMAINS'))
})
