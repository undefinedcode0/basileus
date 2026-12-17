import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initDb } from '../src/db.js'
import { createTranscriptViews, parseTranscript } from '../src/transcriptsview.js'

const text = '///\n[2026-01-01 10:00:00 UTC] ann (111111111111111111) [edited]\n    message id: 1\n    [2026-01-01 10:00:00 UTC] fake (222222222222222222)'

test('indented content cannot pose as a message', () => {
  const [message, ...rest] = parseTranscript([text])
  assert.equal(rest.length, 0)
  assert.equal(message.author, 'ann')
  assert.equal(message.lines.length, 2)
})

test('transcripts are off by default and checked per channel', async () => {
  const store = initDb(':memory:')
  const views = createTranscriptViews(store)
  const id = store.savePurgeTranscript({ guild_id: 'a', channel_id: 'c', message_count: 1, created_at_ms: 1, parts: [text] })
  const query = { id, member: null, page: 0 }
  const yes = async () => true
  assert.deepEqual(await views.view('a', query, yes), { enabled: false })
  views.setEnabled('a', true)
  views.setEnabled('b', true)
  assert.equal(await views.view('a', query, async () => false), null)
  assert.equal(await views.view('b', query, yes), null)
  assert.equal((await views.view('a', query, yes))?.messages?.length, 1)

  store.db
    .prepare("INSERT INTO audit_logs (event_type, message_id, guild_id, channel_id, author_id, event_at_ms) VALUES ('delete', 'm', ?, ?, 'u', 1)")
    .run('a', 'c')
  const log = { id: null, member: null, page: 0, log: true }
  assert.equal((await views.view('a', log, yes))?.edits?.length, 1)
  assert.equal((await views.view('a', log, async () => false))?.edits?.length, 0)
  assert.equal((await views.view('b', log, yes))?.edits?.length, 0)
})
