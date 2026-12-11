import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Jimp } from '../src/jimp.js'
import { computeAllHashes, hammingDistance } from '../src/antiscam.js'

async function structuredImage(seed: number) {
  const img = new Jimp({ width: 200, height: 200, color: 0xffffffff })
  img.scan(0, 0, 200, 200, function (x, y, idx) {
    const v = Math.floor(128 + 100 * Math.sin((x + seed) / 12) * Math.cos((y + seed) / 18))
    this.bitmap.data[idx] = v
    this.bitmap.data[idx + 1] = Math.floor(v * 0.6)
    this.bitmap.data[idx + 2] = 255 - v
    this.bitmap.data[idx + 3] = 255
  })
  return img
}

test('resize + recompress re-upload stays within default distance threshold on all 3 algorithms', async () => {
  const base = await structuredImage(0)
  const baseBuf = await base.getBuffer('image/png')
  const reupload = base.clone().resize({ w: 190, h: 190 }).resize({ w: 200, h: 200 })
  const reuploadBuf = await reupload.getBuffer('image/png')

  const a = await computeAllHashes(baseBuf)
  const b = await computeAllHashes(reuploadBuf)

  const DEFAULT_THRESHOLD = 10
  assert.ok(hammingDistance(a.dhash, b.dhash) <= DEFAULT_THRESHOLD)
  assert.ok(hammingDistance(a.ahash, b.ahash) <= DEFAULT_THRESHOLD)
  assert.ok(hammingDistance(a.phash, b.phash) <= DEFAULT_THRESHOLD)
})

test('unrelated images land well outside the default threshold', async () => {
  const a = await computeAllHashes(await (await structuredImage(0)).getBuffer('image/png'))
  const b = await computeAllHashes(await (await structuredImage(500)).getBuffer('image/png'))

  const DEFAULT_THRESHOLD = 10
  assert.ok(hammingDistance(a.dhash, b.dhash) > DEFAULT_THRESHOLD)
})

test('hashes are deterministic - same input always produces the same hash', async () => {
  const buf = await (await structuredImage(42)).getBuffer('image/png')
  const a = await computeAllHashes(buf)
  const b = await computeAllHashes(buf)
  assert.deepEqual(a, b)
})

test('hammingDistance is 0 for identical hashes and symmetric', () => {
  assert.equal(hammingDistance('abcd1234abcd1234', 'abcd1234abcd1234'), 0)
  assert.equal(hammingDistance('0000000000000000', 'ffffffffffffffff'), 64)
  assert.equal(hammingDistance('ab12', '12ab'), hammingDistance('12ab', 'ab12'))
})