import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FILTER_PAGE_PREFIX, buildFilterPage, decodeFilterPageId, encodeFilterPageId } from '../src/filterpager.js'
import { describeFilterRow, type StoredFilter } from '../src/wordfilter.js'

import { botSource } from './helpers/source.js'
const src = botSource

function after(marker: string, length: number): string {
  const at = src.indexOf(marker)
  assert.ok(at >= 0, `expected index.ts to contain: ${marker}`)
  return src.slice(at, at + length)
}

const OWNER = '123456789012345678'

function rowsOf(count: number): StoredFilter[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    label: `filter ${i + 1}`,
    pattern: 'x',
    flags: 'i',
    source: JSON.stringify({ terms: Array.from({ length: 12 }, (_, j) => `word${i}x${j}`), opts: { leet: true, gap: true, repeat: 0, boundaries: true } }),
  }))
}

const buttons = (view: ReturnType<typeof buildFilterPage>) => (view.components[0].toJSON().components as any[])

test('button ids carry the page and the owner, and anything else is rejected', () => {
  const id = encodeFilterPageId({ page: 3, ownerId: OWNER })
  assert.equal(id, `wfl:3:${OWNER}`)
  assert.deepEqual(decodeFilterPageId(id), { page: 3, ownerId: OWNER })
  for (const bad of ['wfl:indicator', 'wfl:-1:1', 'wfl:x:1', 'wfl:1:', 'wfl:1:abc', 'cases:1:2:a:3', 'wfl:1:2:3', '', `wfl:1:${'9'.repeat(30)}`]) {
    assert.equal(decodeFilterPageId(bad), null, bad)
  }
  assert.ok(id.length <= 100 && id.startsWith(FILTER_PAGE_PREFIX))
})

test('a list that fits one page has no buttons and says how many filters there are', () => {
  const view = buildFilterPage({ rows: rowsOf(3), page: 0, ownerId: OWNER })
  assert.equal(view.components.length, 0)
  const data = view.embeds[0].toJSON()
  assert.equal(data.footer?.text, 'Page 1 of 1 | 3 filters')
  assert.equal(data.description?.split('\n').length, 3)
})

test('a long list gets Previous, Next and a page indicator, and the first page cannot go back', () => {
  const view = buildFilterPage({ rows: rowsOf(80), page: 0, ownerId: OWNER })
  const [prev, indicator, next] = buttons(view)
  assert.equal(prev.disabled, true)
  assert.equal(next.disabled, false)
  assert.equal(next.custom_id, `wfl:1:${OWNER}`)
  assert.match(indicator.label, /^1 \/ \d+$/)
  assert.equal(indicator.disabled, true)
  assert.ok(new Set([prev.custom_id, indicator.custom_id, next.custom_id]).size === 3, 'every button id is distinct')
})

test('the last page cannot go forward and Previous points one page back', () => {
  const pages = Number(/of (\d+)/.exec(buildFilterPage({ rows: rowsOf(80), page: 0, ownerId: OWNER }).embeds[0].toJSON().footer!.text)![1])
  const view = buildFilterPage({ rows: rowsOf(80), page: pages - 1, ownerId: OWNER })
  const [prev, , next] = buttons(view)
  assert.equal(next.disabled, true)
  assert.equal(prev.disabled, false)
  assert.equal(prev.custom_id, `wfl:${pages - 2}:${OWNER}`)
})

test('a page number that is too high or too low is kept in range, for when the list changed since it was opened', () => {
  const last = buildFilterPage({ rows: rowsOf(80), page: 9999, ownerId: OWNER }).embeds[0].toJSON().footer!.text
  const first = buildFilterPage({ rows: rowsOf(80), page: -5, ownerId: OWNER }).embeds[0].toJSON().footer!.text
  assert.match(last, /^Page (\d+) of \1 \|/)
  assert.match(first, /^Page 1 of/)
  assert.equal(buildFilterPage({ rows: rowsOf(80), page: Number.NaN, ownerId: OWNER }).embeds[0].toJSON().footer!.text, first)
})

test('every filter appears on exactly one page, whole, in order, and each page fits an embed', () => {
  const rows = rowsOf(159)
  const seen: string[] = []
  let page = 0
  for (;;) {
    const view = buildFilterPage({ rows, page, ownerId: OWNER })
    const data = view.embeds[0].toJSON()
    assert.ok((data.description ?? '').length <= 4096)
    seen.push(...(data.description ?? '').split('\n'))
    const next = buttons(view).at(-1)
    if (!view.components.length || next.disabled) break
    page++
  }
  assert.deepEqual(seen, rows.map((r) => describeFilterRow(r)))
})

test('an empty list says so and has no buttons', () => {
  const view = buildFilterPage({ rows: [], page: 0, ownerId: OWNER })
  assert.equal(view.components.length, 0)
  assert.match(view.embeds[0].toJSON().description ?? '', /No filters yet/)
  assert.equal(view.embeds[0].toJSON().footer?.text, 'No filters')
})

test('the page buttons are routed before slash commands and only the opener with Manage Server can use them', () => {
  const router = after("client.on('interactionCreate'", 600)
  assert.ok(router.includes('FILTER_PAGE_PREFIX'))
  const handler = after('async function handleFilterPageButton', 1500)
  const owner = handler.indexOf('state.ownerId')
  const permission = handler.indexOf('PermissionsBitField.Flags.ManageGuild')
  const update = handler.indexOf('interaction.update(')
  assert.ok(owner >= 0 && permission > owner && update > permission, 'owner check, then permission check, then the page change')
  assert.ok(handler.includes('interaction.guildId'))
})
