import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scoreOcrText } from '../src/antiscam.js'

function shouldFlag(text: string, opts?: { aggressive?: boolean }) {
  return scoreOcrText(text, opts).score >= 60
}

test('flags: brand + soft crypto (typo "giveway")', () => {
  const r = scoreOcrText("Has anyone saw the new Mr. Beast video? He's doing a free crypto giveway here: https://something.com/")
  assert.ok(r.score >= 60, `score was ${r.score}`)
})

test('flags: named brand not on the explicit list, via opener + hard crypto', () => {
  assert.ok(
    shouldFlag('We are pleased to announce our exclusive BTC giveaway. Connect your wallet now to claim your reward: bit.ly/x'),
  )
})

test('flags: andrew tate named + soft giveaway', () => {
  assert.ok(shouldFlag('Andrew Tate is doing a free crypto giveaway, join here t.me/x'))
})

test('does not flag: legit partnership announcement with a real discord invite', () => {
  assert.ok(!shouldFlag('We are pleased to announce our new partner server! Join now: discord.gg/coolserver'))
})

test('does not flag: legit community giveaway, opener + soft wording, no hard crypto', () => {
  assert.ok(!shouldFlag('We are pleased to announce our holiday giveaway! First 50 to claim get a free role, act now!'))
})

test('does not flag: plain business announcement, no crypto', () => {
  assert.ok(!shouldFlag("We are excited to announce our new merch line is dropping this Friday!"))
})

test('does not flag: brand + opener but no crypto signal at all', () => {
  assert.ok(!shouldFlag('We are pleased to announce Mr Beast will be doing a charity stream next week'))
})

test('does not flag: benign brand-only mention', () => {
  assert.ok(!shouldFlag('MrBeast just posted a new video about pizza, check it out!'))
})

test('does not flag: benign crypto-only mention', () => {
  assert.ok(!shouldFlag('hey does anyone have bitcoin they want to trade for eth, dm me'))
})

test('"give way" (traffic phrase) does not collide with the giveaway typo pattern', () => {
  assert.ok(!shouldFlag('mr beast says drivers should give way at roundabouts'))
})

test('giveaway typo variants all match', () => {
  for (const word of ['giveaway', 'give away', 'give-away', 'giveway']) {
    const r = scoreOcrText(`mr beast crypto ${word} claim your btc now`)
    assert.ok(r.hits.includes('crypto_giveaway'), `"${word}" did not match crypto_giveaway`)
  }
})

test('aggressive mode folds leetspeak', () => {
  // the ONLY crypto/giveaway signal here is leetspeak-obscured, so this isolates
  // what folding actually contributes instead of a cleartext phrase masking it
  const input = 'mr beast is doing a b1tc0in g1v34w4y, act now'
  const plain = scoreOcrText(input, { aggressive: false })
  const aggressive = scoreOcrText(input, { aggressive: true })
  assert.ok(aggressive.score > plain.score, `expected aggressive (${aggressive.score}) > plain (${plain.score})`)
  assert.ok(aggressive.score >= 60, `expected aggressive to actually flag, got ${aggressive.score}`)
})

test('aggressive mode collapses spaced-out letters', () => {
  const plain = scoreOcrText('m r b e a s t giveaway, connect your wallet, btc now', { aggressive: false })
  const aggressive = scoreOcrText('m r b e a s t giveaway, connect your wallet, btc now', { aggressive: true })
  assert.ok(!plain.hits.includes('brand_impersonation'))
  assert.ok(aggressive.hits.includes('brand_impersonation'))
})

test('non-aggressive (OCR) mode does NOT fold leetspeak - avoids amplifying OCR noise', () => {
  const r = scoreOcrText('b1tc0in g1v34w4y', { aggressive: false })
  assert.ok(!r.hits.includes('crypto_giveaway'))
})

test('safe normalization (NFKC + zero-width strip) always applies, even non-aggressive', () => {
  // fullwidth unicode variant of "mr beast", plus zero-width spaces spliced into "giveaway"
  const fullwidthBeast = 'ｍｒ ｂｅａｓｔ'
  const zeroWidthGiveaway = 'g\u200Bi\u200Bv\u200Be\u200Ba\u200Bw\u200Bay'
  const r = scoreOcrText(`${fullwidthBeast} crypto ${zeroWidthGiveaway} claim btc now`, { aggressive: false })
  assert.ok(r.hits.includes('brand_impersonation'), 'fullwidth brand name should still match after NFKC')
  assert.ok(r.hits.includes('crypto_giveaway'), 'zero-width-stuffed giveaway should still match')
})

import { detectGiftPhishing, extractHosts, looksLikeBrandHost, editDistance } from '../src/antiscam.js'

test('flags: free nitro bait pointing at an unknown domain', () => {
  const r = scoreOcrText('@everyone free discord nitro for everyone, claim here https://discordnitro-gift.example/claim', { aggressive: true })
  assert.ok(r.score >= 60 && r.hits.includes('gift_phishing'), `score ${r.score} ${r.hits}`)
})

test('flags: lookalike steam domain with a trade offer', () => {
  assert.ok(shouldFlag('hey check my trade offer https://steamcommunlty.com/tradeoffer/new/?partner=123', { aggressive: true }))
})

test('flags: masked markdown link whose visible text claims to be official', () => {
  assert.ok(shouldFlag('[discord.com/gift](https://dlscord-app.com/nitro) claim your nitro', { aggressive: true }))
})

test('flags: leetspeak bait and a bare domain with no scheme', () => {
  assert.ok(shouldFlag('fr33 n1tr0 for all, cl4im at https://d1scord-gifts.xyz', { aggressive: true }))
  assert.ok(shouldFlag('free nitro discord-nitro.gift', { aggressive: true }))
})

test('flags: the same bait read from an image (non-aggressive OCR mode)', () => {
  assert.ok(shouldFlag('FREE NITRO claim at discord-nitro.xyz', { aggressive: false }))
})

test('does not flag: real server giveaways and official links', () => {
  assert.equal(shouldFlag('free nitro giveaway in our server! join at discord.gg/abc123', { aggressive: true }), false)
  assert.equal(shouldFlag('free games on steam this week https://store.steampowered.com/app/10', { aggressive: true }), false)
  assert.equal(shouldFlag('got free nitro from my phone plan, details at https://www.youtube.com/watch?v=abc', { aggressive: true }), false)
})

test('does not flag: bait wording with no link, or a lookalike host with no bait', () => {
  assert.equal(shouldFlag('nitro is so expensive lol, i wish there was free nitro', { aggressive: true }), false)
  assert.equal(shouldFlag('you can find more bots at discordbotlist.com', { aggressive: true }), false)
})

test('official domains cannot be spoofed with a trailing or prefixed lookalike', () => {
  assert.equal(looksLikeBrandHost('discord.com'), false)
  assert.equal(looksLikeBrandHost('cdn.discordapp.com'), false)
  assert.equal(looksLikeBrandHost('discord.com.evil.xyz'), true)
  assert.equal(looksLikeBrandHost('evil-discord.com'), true)
  assert.equal(looksLikeBrandHost('dlscord.gift'), true)
  assert.equal(looksLikeBrandHost('discrod-app.com'), true)
  assert.equal(looksLikeBrandHost('disco.com'), false)
})

test('extractHosts finds schemed and bare domains and ignores file names', () => {
  assert.deepEqual(extractHosts('see https://a.example/x and b.example plus notes.txt and image.png'), ['a.example', 'b.example'])
  assert.deepEqual(extractHosts('no links here, just e.g. words'), [])
})

test('editDistance counts a swapped pair of letters as one edit', () => {
  assert.equal(editDistance('discord', 'discrod'), 1)
  assert.equal(editDistance('discord', 'dlscord'), 1)
  assert.equal(editDistance('abc', 'abc'), 0)
  assert.equal(editDistance('', 'abc'), 3)
})

test('detectGiftPhishing needs a suspicious link, not just wording', () => {
  assert.equal(detectGiftPhishing('free nitro for everyone'), false)
  assert.equal(detectGiftPhishing('free nitro for everyone https://discord.gift/abc'), false)
  assert.equal(detectGiftPhishing('free nitro for everyone https://nitro-free.xyz/abc'), true)
})