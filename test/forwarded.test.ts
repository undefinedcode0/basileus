import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { readable } from '../src/forwarded.js'

const snapshots = (...texts: string[]) => new Map(texts.map((content, i) => [String(i), { content }]))

test('a message with its own text is read as it is', () => {
  assert.deepEqual(readable({ content: 'hi', messageSnapshots: snapshots('other') }), { content: 'hi', forwarded: false })
})

test('a forward is read from its snapshot', () => {
  assert.deepEqual(readable({ content: '', messageSnapshots: snapshots('bad word') }), { content: 'bad word', forwarded: true })
})

test('a message with no text anywhere is not treated as a forward', () => {
  for (const msg of [{}, { content: '' }, { content: '', messageSnapshots: snapshots('') }]) {
    assert.deepEqual(readable(msg), { content: '', forwarded: false })
  }
})

test('every text filter and the spam guard read forwards, and only an own message is punished by the word and link filters', () => {
  const src = fs.readFileSync(new URL('../src/messagescan.ts', import.meta.url), 'utf8')
  assert.equal(src.split('= readable(msg)').length - 1, 4)
  assert.ok(src.includes('if (!forwarded && member.moderatable)'))
  const word = src.slice(src.indexOf('async function handleWordFilter'))
  assert.ok(word.indexOf('if (forwarded)') < word.indexOf('insertWarn.run'))
})
