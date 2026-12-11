import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Jimp } from '../src/jimp.js'
import { prepareForOcr, otsuThreshold, meanLuminance, luminanceStdDev, flattenOntoWhite, OCR_RETRY_CONFIDENCE } from '../src/antiscam.js'

async function solid(width: number, height: number, color: number) {
  return new Jimp({ width, height, color })
}

async function png(img: Awaited<ReturnType<typeof solid>>) {
  return Buffer.from(await img.getBuffer('image/png'))
}

function twoTone(width: number, height: number, bg: number, fg: number) {
  const img = new Jimp({ width, height, color: bg })
  img.scan(0, 0, width, Math.floor(height / 3), function (x, y, idx) {
    this.bitmap.data.writeUInt32BE(fg, idx)
  })
  return img
}

test('retry confidence sits where the benchmark put it', () => {
  assert.equal(OCR_RETRY_CONFIDENCE, 88)
})

test('prepareForOcr upscales small images and caps the scale at 4x', async () => {
  const out = await Jimp.read(await prepareForOcr(await png(twoTone(200, 50, 0xffffffff, 0x000000ff))))
  assert.equal(out.width, 800)
  assert.equal(out.height, 200)
})

test('prepareForOcr upscales to the target width when that is under the cap', async () => {
  const out = await Jimp.read(await prepareForOcr(await png(twoTone(700, 100, 0xffffffff, 0x000000ff))))
  assert.equal(out.width, 1400)
})

test('prepareForOcr leaves wide images at their own size', async () => {
  const out = await Jimp.read(await prepareForOcr(await png(twoTone(1600, 40, 0xffffffff, 0x000000ff))))
  assert.equal(out.width, 1600)
})

test('prepareForOcr inverts light-on-dark images so text ends up dark', async () => {
  const dark = twoTone(300, 90, 0x101010ff, 0xf0f0f0ff)
  const out = await Jimp.read(await prepareForOcr(await png(dark)))
  assert.ok(meanLuminance(out) > 150, `mean ${meanLuminance(out)}`)
})

test('prepareForOcr keeps dark-on-light images as they are', async () => {
  const light = twoTone(300, 90, 0xf5f5f5ff, 0x101010ff)
  const out = await Jimp.read(await prepareForOcr(await png(light)))
  assert.ok(meanLuminance(out) > 150, `mean ${meanLuminance(out)}`)
})

test('prepareForOcr flattens transparency onto white instead of treating it as black', async () => {
  const img = new Jimp({ width: 300, height: 90, color: 0x00000000 })
  img.scan(0, 0, 300, 30, function (x, y, idx) {
    this.bitmap.data.writeUInt32BE(0x202020ff, idx)
  })
  const out = await Jimp.read(await prepareForOcr(await png(img)))
  assert.ok(meanLuminance(out) > 150, `mean ${meanLuminance(out)}`)
})

test('prepareForOcr binarize produces only black and white pixels', async () => {
  const img = twoTone(300, 90, 0xe0e0e0ff, 0x303030ff)
  const out = await Jimp.read(await prepareForOcr(await png(img), { binarize: true }))
  const seen = new Set<number>()
  for (let i = 0; i < out.bitmap.data.length; i += 4) seen.add(out.bitmap.data[i])
  assert.deepEqual([...seen].sort((a, b) => a - b), [0, 255])
})

test('prepareForOcr refuses images too large for a retry pass', async () => {
  await assert.rejects(prepareForOcr(await png(await solid(3200, 2600, 0xffffffff))), /too large/)
})

test('otsuThreshold lands between the two tones', () => {
  const img = twoTone(100, 60, 0xc8c8c8ff, 0x3c3c3cff)
  img.greyscale()
  const t = otsuThreshold(img)
  assert.ok(t >= 0x3c && t < 0xc8, `threshold ${t}`)
})

test('flattenOntoWhite blends partial alpha toward white and leaves opaque pixels alone', async () => {
  const img = new Jimp({ width: 2, height: 1, color: 0x000000ff })
  img.bitmap.data.writeUInt32BE(0x00000080, 4)
  flattenOntoWhite(img)
  assert.deepEqual([...img.bitmap.data.slice(0, 4)], [0, 0, 0, 255])
  const [r, g, b, a] = [...img.bitmap.data.slice(4, 8)]
  assert.ok(r > 120 && r < 135 && r === g && g === b, `blended ${r}`)
  assert.equal(a, 255)
})

test('prepareForOcr refuses images with no contrast, since there is nothing to read', async () => {
  for (const color of [0xffffffff, 0x000000ff, 0x808080ff]) {
    await assert.rejects(prepareForOcr(await png(await solid(400, 120, color))), /no contrast/)
  }
})

test('prepareForOcr still accepts faint but real contrast', async () => {
  const faint = twoTone(400, 120, 0xd0d0d0ff, 0xb0b0b0ff)
  await assert.doesNotReject(prepareForOcr(await png(faint)))
})

test('luminanceStdDev is zero for a flat image and large for a two-tone one', async () => {
  const flat = await Jimp.read(await png(await solid(100, 100, 0x808080ff)))
  flat.greyscale()
  assert.ok(luminanceStdDev(flat) < 1)
  const split = await Jimp.read(await png(twoTone(100, 90, 0xffffffff, 0x000000ff)))
  split.greyscale()
  assert.ok(luminanceStdDev(split) > 80)
})