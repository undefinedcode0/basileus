import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diffWords, renderDiffSide } from '../src/util.js'

function render(before: string, after: string) {
  const ops = diffWords(before, after)
  return { before: renderDiffSide(ops, 'before'), after: renderDiffSide(ops, 'after') }
}

test('identical text: no markup on either side', () => {
  const r = render('hello world', 'hello world')
  assert.equal(r.before, 'hello world')
  assert.equal(r.after, 'hello world')
})

test('pure addition: before unchanged, after shows the new word marked', () => {
  const r = render('hello world', 'hello big world')
  assert.equal(r.before, 'hello world')
  assert.equal(r.after, 'hello __**big**__ world')
})

test('pure removal: before shows removed word marked, after is just the remainder', () => {
  const r = render('hello big world', 'hello world')
  assert.equal(r.before, 'hello __**big**__ world')
  assert.equal(r.after, 'hello world')
})

test('a word changed mid-sentence marks only that word on each side', () => {
  const r = render('the cat sat down', 'the dog sat down')
  assert.equal(r.before, 'the __**cat**__ sat down')
  assert.equal(r.after, 'the __**dog**__ sat down')
})

test('completely different text marks (almost) everything', () => {
  const r = render('red fox', 'blue car')
  assert.ok(r.before.includes('__**red fox**__') || r.before.startsWith('__**'))
  assert.ok(r.after.includes('__**blue car**__') || r.after.startsWith('__**'))
})

test('empty before (new content added to a previously-empty message)', () => {
  const r = render('', 'hello')
  assert.equal(r.before, '')
  assert.equal(r.after, '__**hello**__')
})

test('empty after (message edited to be empty)', () => {
  const r = render('hello', '')
  assert.equal(r.before, '__**hello**__')
  assert.equal(r.after, '')
})

test('multiple consecutive word substitutions group into one marked phrase, not alternating single words', () => {
  const r = render('a b c d', 'a x y d')
  assert.equal(r.before, 'a __**b c**__ d')
  assert.equal(r.after, 'a __**x y**__ d')
})

test('both empty', () => {
  const r = render('', '')
  assert.equal(r.before, '')
  assert.equal(r.after, '')
})

test('adjacent changed words are coalesced into one marked span, not one per word', () => {
  const ops = diffWords('a b c d', 'a x y d')
  const removedOps = ops.filter((o) => o.type === 'removed')
  const addedOps = ops.filter((o) => o.type === 'added')
  assert.equal(removedOps.length, 1, 'all removed words should coalesce into a single op')
  assert.equal(addedOps.length, 1, 'all added words should coalesce into a single op')
  assert.equal(removedOps[0].text, 'b c')
  assert.equal(addedOps[0].text, 'x y')
})

test('rejoining ops (ignoring type) reconstructs the same words in order - no words lost', () => {
  const before = 'the quick brown fox'
  const after = 'the slow brown fox jumps'
  const ops = diffWords(before, after)
  const reconstructedBefore = ops.filter((o) => o.type !== 'added').map((o) => o.text).join(' ')
  const reconstructedAfter = ops.filter((o) => o.type !== 'removed').map((o) => o.text).join(' ')
  assert.equal(reconstructedBefore, before)
  assert.equal(reconstructedAfter, after)
})

test('whitespace-only changes (e.g. double space to single) are still diffed without crashing', () => {
  const r = render('hello  world', 'hello world')
  assert.equal(typeof r.before, 'string')
  assert.equal(typeof r.after, 'string')
})
