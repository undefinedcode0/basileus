import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initDb } from '../src/db.js'
import { createAccessList, MAX_LISTED } from '../src/accesslist.js'

test('people can be listed, found per server and removed', () => {
  const list = createAccessList(initDb(':memory:'))
  assert.equal(list.add('g1', 'u1', 'one', 'm', 5), 'added')
  assert.equal(list.add('g1', 'u1', 'one', 'm'), 'exists')
  list.add('g2', 'u1', 'one', 'm')
  assert.ok(list.has('g1', 'u1'))
  assert.ok(!list.has('g1', 'u2'))
  assert.deepEqual(list.guildsFor('u1').sort(), ['g1', 'g2'])
  assert.deepEqual(list.list('g1'), [{ userId: 'u1', username: 'one', addedBy: 'm', at: 5 }])
  assert.equal(list.remove('g1', 'u1'), true)
  assert.equal(list.remove('g1', 'u1'), false)
  assert.deepEqual(list.guildsFor('u1'), ['g2'])
})

test('the list has a size limit per server', () => {
  const list = createAccessList(initDb(':memory:'))
  for (let i = 0; i < MAX_LISTED; i++) list.add('g', `u${i}`, 'n', 'm')
  assert.equal(list.add('g', 'extra', 'n', 'm'), 'full')
  assert.equal(list.add('other', 'extra', 'n', 'm'), 'added')
})
