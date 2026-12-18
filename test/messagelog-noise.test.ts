import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FRESH_EDIT_WINDOW_MS, isEmptyDeleteReport, isFreshEdit } from '../src/messagehelpers.js'

const read = (file: string) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')

test('only a recent edit stamp counts as a fresh edit', () => {
  const now = 1_800_000_000_000
  assert.equal(isFreshEdit(now - 2_000, now), true)
  assert.equal(isFreshEdit(now + 2_000, now), true)
  assert.equal(isFreshEdit(now - FRESH_EDIT_WINDOW_MS - 1, now), false)
  assert.equal(isFreshEdit(now + FRESH_EDIT_WINDOW_MS + 1, now), false)
  assert.equal(isFreshEdit(null, now), false)
  assert.equal(isFreshEdit(undefined, now), false)
})

test('a delete report is empty only when nothing at all is known about it', () => {
  const empty = { authorId: null, content: null, attachmentCount: 0, executorTag: null }
  assert.equal(isEmptyDeleteReport(empty), true)
  assert.equal(isEmptyDeleteReport({ ...empty, content: '   ' }), true)
  assert.equal(isEmptyDeleteReport({ ...empty, authorId: '1' }), false)
  assert.equal(isEmptyDeleteReport({ ...empty, content: 'hi' }), false)
  assert.equal(isEmptyDeleteReport({ ...empty, attachmentCount: 1 }), false)
  assert.equal(isEmptyDeleteReport({ ...empty, executorTag: 'mod (2)' }), false)
})

test('the edit log only skips stale updates when the before text is unknown, and before anything is scanned', () => {
  const log = read('messagelog.ts')
  const unknown = log.indexOf('const beforeUnknown = oldContent === null')
  const cheap = log.indexOf('beforeUnknown && !newMsg.partial && !isFreshEdit(newMsg.editedTimestamp)')
  const fetchAt = log.indexOf('newMsg.fetch()')
  const afterFetch = log.indexOf('beforeUnknown && !isFreshEdit((fullNewMsg ?? newMsg).editedTimestamp)')
  const scan = log.indexOf('scanMessage(fullNewMsg')
  assert.ok(unknown >= 0 && cheap > unknown && fetchAt > cheap && afterFetch > fetchAt && scan > afterFetch)
})

test('the delete log drops empty reports after the audit row is written', () => {
  const log = read('messagelog.ts')
  const del = log.slice(log.indexOf("client.on('messageDelete'"))
  const audit = del.indexOf("event_type: 'delete'")
  const skip = del.indexOf('isEmptyDeleteReport(')
  const send = del.indexOf('logChannel')
  assert.ok(audit >= 0 && skip > audit && send > audit)
  assert.ok(del.indexOf('.send(') > skip)
})
