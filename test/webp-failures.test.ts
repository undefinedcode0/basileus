import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { Jimp } from '../src/jimp.js'
import { evaluateImage, ocrImage, terminateOcrWorker, OCR_NOISE } from '../src/antiscam.js'

const WEBP_32x16 =
  'UklGRioAAABXRUJQVlA4TB0AAAAvH8ADAA9wEviTwJ8Efv7jAQKBJH/pARaI6H8ULwA='

const ANIMATED_WEBP_8x8 =
  'UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAcAAAcAAGQAAAJWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAGQAAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA='

const opts = { phashDistanceMax: 10, ocrScoreMin: 60 }

after(async () => {
  await terminateOcrWorker()
})

test('jimp decodes webp (lossless fixture, left half dark, right half light)', async () => {
  const img = await Jimp.read(Buffer.from(WEBP_32x16, 'base64'))
  assert.equal(img.width, 32)
  assert.equal(img.height, 16)
  const dark = img.getPixelColor(2, 2) >>> 24
  const light = img.getPixelColor(24, 8) >>> 24
  assert.ok(dark < 40 && light > 220, `dark ${dark} light ${light}`)
})

test('jimp rejects a malformed webp instead of hanging or crashing', async () => {
  await assert.rejects(Jimp.read(Buffer.from('RIFF....WEBPgarbage')))
})

test('an animated webp is reported as animated, not as a generic decode failure', async () => {
  await assert.rejects(Jimp.read(Buffer.from(ANIMATED_WEBP_8x8, 'base64')), /animated webp is not supported/)
  const r = await evaluateImage(Buffer.from(ANIMATED_WEBP_8x8, 'base64'), [], opts)
  assert.equal(r.decodeError, 'animated webp is not supported')
})

test('native reader errors for an unreadable image do not reach the console after the scan returns', async () => {
  const leaked: string[] = []
  const out = process.stdout.write
  const err = process.stderr.write
  process.stdout.write = ((chunk: any, ...args: any[]) => {
    leaked.push(String(chunk))
    return (out as any).apply(process.stdout, [chunk, ...args])
  }) as any
  process.stderr.write = ((chunk: any, ...args: any[]) => {
    leaked.push(String(chunk))
    return (err as any).apply(process.stderr, [chunk, ...args])
  }) as any
  try {
    await evaluateImage(Buffer.from(ANIMATED_WEBP_8x8, 'base64'), [], opts)
    await new Promise((resolve) => setTimeout(resolve, 300))
  } finally {
    process.stdout.write = out
    process.stderr.write = err
  }
  const noise = leaked.flatMap((c) => c.split('\n')).filter((line) => OCR_NOISE.some((p) => p.test(line)))
  assert.deepEqual(noise, [])
})

test('evaluateImage hashes a webp the same way it hashes any other image', async () => {
  const r = await evaluateImage(Buffer.from(WEBP_32x16, 'base64'), [], opts)
  assert.equal(r.decodeError, null)
  assert.ok(r.hashes && r.hashes.dhash.length > 0)
})

test('an unreadable image does not crash the process and falls back to OCR-only', async () => {
  const garbage = Buffer.from('this is not an image at all, just some bytes'.repeat(5))
  const r = await evaluateImage(garbage, [], opts)
  assert.equal(r.hashes, null)
  assert.ok(r.decodeError)
  assert.equal(r.flagged, false)
  assert.equal(r.ocrText, '')
})

test('the ocr worker keeps working after a failed job', async () => {
  const flat = Buffer.from(await new Jimp({ width: 200, height: 80, color: 0xffffffff }).getBuffer('image/png'))
  await assert.doesNotReject(ocrImage(flat))
})