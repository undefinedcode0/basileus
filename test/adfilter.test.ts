import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scoreAdText, AD_SCORE_MIN } from '../src/adfilter.js'

const flags = (text: string) => scoreAdText(text).score >= AD_SCORE_MIN

test('flags: selling plus a contact call to action, with a price', () => {
  const r = scoreAdText('selling cheap followers and likes, dm me for prices, limited spots')
  assert.deepEqual(r.hits, ['selling', 'contact_cta', 'price'])
  assert.ok(r.score >= AD_SCORE_MIN)
})

test('flags: selling plus a price alone, and selling plus an external contact', () => {
  assert.ok(flags('selling accounts $5 each'))
  assert.ok(flags('buy nitro cheap, telegram @shopname'))
  assert.ok(flags('robux for sale, paypal accepted'))
})

test('flags: leetspeak evasion of the selling wording', () => {
  assert.ok(flags('s3lling cheap f0llowers, dm me'))
})

test('does not flag: a single signal on its own', () => {
  assert.equal(flags('anyone selling nitro?'), false)
  assert.equal(flags('dm me if you want to play later'), false)
  assert.equal(flags('what is the price of the new gpu?'), false)
})

test('does not flag: commissions and ordinary chat', () => {
  assert.equal(flags('commissions open! $20 per sketch, dm me'), false)
  assert.equal(flags('my account got locked, how do i contact support'), false)
  assert.equal(flags(''), false)
})

test('price detection is not defeated by the leetspeak folding of $ and digits', () => {
  assert.ok(scoreAdText('selling accounts $5 each').hits.includes('price'))
})