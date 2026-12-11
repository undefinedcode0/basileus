import { test } from 'node:test'
import assert from 'node:assert/strict'
import { siteUrl } from '../src/siteurl.js'
import { APPEAL_OFFER_DM } from '../src/appeals.js'
import { buildHelpEmbed } from '../src/help.js'

function withSite<T>(value: string | undefined, fn: () => T): T {
  const prev = process.env.SITE_URL
  if (value === undefined) delete process.env.SITE_URL
  else process.env.SITE_URL = value
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = prev
  }
}

test('SITE_URL is opt-in, trimmed, and only accepted as an https url', () => {
  assert.equal(withSite(undefined, siteUrl), null)
  assert.equal(withSite('', siteUrl), null)
  assert.equal(withSite('  https://example.org/// ', siteUrl), 'https://example.org')
  assert.equal(withSite('https://example.org/bot', siteUrl), 'https://example.org/bot')
  for (const bad of ['http://example.org', 'example.org', 'javascript:alert(1)', 'https://', 'https://a b.org']) {
    assert.equal(withSite(bad, siteUrl), null, bad)
  }
})

test('the appeal offer DM links the appeals page only when a site is set', () => {
  assert.ok(!APPEAL_OFFER_DM(1, 'https://discord.gg/x').includes('How appeals work'))
  assert.ok(APPEAL_OFFER_DM(1, 'https://discord.gg/x', 'https://example.org').includes('<https://example.org/appeals>'))
})

test('/help shows the website line only when a site is set', () => {
  assert.ok(!withSite(undefined, () => buildHelpEmbed().toJSON().description ?? '').includes('Website'))
  assert.ok(withSite('https://example.org', () => buildHelpEmbed().toJSON().description ?? '').includes('Website: https://example.org'))
})
