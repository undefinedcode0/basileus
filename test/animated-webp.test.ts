import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { Jimp } from '../src/jimp.js'
import { evaluateAttachment, evaluateImage, terminateOcrWorker } from '../src/antiscam.js'
import { renderAnimatedWebpFrames, MAX_CANVAS_PIXELS } from '../src/animated-webp.js'
import { frameStill, isAnimatedWebp, parseAnimatedWebp, pickFrameIndices } from '../src/webp-frames.js'

after(() => terminateOcrWorker())

const b64 = (s: string) => Buffer.from(s, 'base64')
const BLUE4 = b64('UklGRhwAAABXRUJQVlA4TA8AAAAvA8AAAAcQ0f/+ByKi/wEA')
const RED4 = b64('UklGRhwAAABXRUJQVlA4TA8AAAAvA8AAAAcQ/Y/+ByKi/wEA')
const HALF_BLUE4 = b64('UklGRhwAAABXRUJQVlA4TA8AAAAvA8AAEAcQ0f8CBiKi/wEA')
const RED16 = b64('UklGRhwAAABXRUJQVlA4TA8AAAAvD8ADAAcQ/Y/+ByKi/wEA')
const PATTERN64 = b64(
  'UklGRvYAAABXRUJQVlA4TOkAAAAvP8APACcgECBMuPZsQyBACDSuCkG2zSRmNdz7ff4D+GfCicBVJEmW0vcQcM0igDgFEGMB/6bY7e754zOi/wzbtg3DdBAGf8LmbehC6Cvu7LvIW9/DYtfzT0MSuEiSsQ3gdBndiGnA7oFlr9ECvGt5mQOoWl7kM7WqQmuXBETnBETnBFSnBDbRlG4NertqyLSKmq/nu2jsC7ubGyQbewB4RfR+9wCvjNzvhDrgIjs2gA1zG0T5cUwjZo/oPWN3ksawDdjd//rdC3b3O4JdJq1I3F+i3VxvJ9c35O5v+uSendzDk3vv2mW7BAA=',
)
// written by a real encoder: a 16x16 red canvas, then a 4x4 blue patch at (4,4)
const PIL_DELTA = b64(
  'UklGRoQAAABXRUJQVlA4WAoAAAACAAAADwAADwAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAA8AAA8AAGQAAAJWUDhMDwAAAC8PwAMABxD9j/4HIqL/AQBBTk1GKAAAAAIAAAIAAAMAAAMAACwBAABWUDhMDwAAAC8DwAAABxDR//4HIqL/AQA=',
)

function chunk(tag: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(tag, 0, 'ascii')
  head.writeUInt32LE(payload.length, 4)
  return Buffer.concat([head, payload, payload.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
}

function imageChunks(still: Buffer): Buffer {
  const parts: Buffer[] = []
  let at = 12
  while (at + 8 <= still.length) {
    const tag = still.toString('ascii', at, at + 4)
    const size = still.readUInt32LE(at + 4)
    if (['ALPH', 'VP8 ', 'VP8L'].includes(tag)) parts.push(chunk(tag, still.subarray(at + 8, at + 8 + size)))
    at += 8 + size + (size & 1)
  }
  return Buffer.concat(parts)
}

type BuiltFrame = { still: Buffer; x?: number; y?: number; w: number; h: number; ms: number; blend?: boolean; dispose?: boolean }

function animated(canvasW: number, canvasH: number, frames: BuiltFrame[]): Buffer {
  const vp8x = Buffer.alloc(10)
  vp8x[0] = 0x12
  vp8x.writeUIntLE(canvasW - 1, 4, 3)
  vp8x.writeUIntLE(canvasH - 1, 7, 3)
  const anmf = frames.map((f) => {
    const p = Buffer.alloc(16)
    p.writeUIntLE((f.x ?? 0) / 2, 0, 3)
    p.writeUIntLE((f.y ?? 0) / 2, 3, 3)
    p.writeUIntLE(f.w - 1, 6, 3)
    p.writeUIntLE(f.h - 1, 9, 3)
    p.writeUIntLE(f.ms, 12, 3)
    p[15] = (f.blend === false ? 2 : 0) | (f.dispose ? 1 : 0)
    return chunk('ANMF', Buffer.concat([p, imageChunks(f.still)]))
  })
  const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', vp8x), chunk('ANIM', Buffer.alloc(6)), ...anmf])
  const head = Buffer.alloc(8)
  head.write('RIFF', 0, 'ascii')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body])
}

async function pixels(png: Buffer) {
  const img = await Jimp.read(png)
  const { data, width, height } = img.bitmap
  const at = (x: number, y: number) => [...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
  return { width, height, at }
}

test('animated webp is recognised by its header flag and nothing else is', () => {
  assert.equal(isAnimatedWebp(PIL_DELTA), true)
  assert.equal(isAnimatedWebp(animated(8, 8, [{ still: BLUE4, w: 4, h: 4, ms: 10 }])), true)
  assert.equal(isAnimatedWebp(BLUE4), false)
  assert.equal(isAnimatedWebp(Buffer.from('not an image at all, just text')), false)
  assert.equal(isAnimatedWebp(Buffer.alloc(0)), false)
})

test('the frame layout a real encoder wrote is read correctly', () => {
  const parsed = parseAnimatedWebp(PIL_DELTA)!
  assert.deepEqual([parsed.width, parsed.height, parsed.frames.length], [16, 16, 2])
  const [first, second] = parsed.frames
  assert.deepEqual([first.x, first.y, first.width, first.height, first.durationMs, first.blend], [0, 0, 16, 16, 100, false])
  assert.deepEqual([second.x, second.y, second.width, second.height, second.durationMs, second.blend, second.disposeToBackground], [4, 4, 4, 4, 300, true, false])
})

test('a frame rewrapped as a still webp decodes at its own size and colour', async () => {
  const parsed = parseAnimatedWebp(PIL_DELTA)!
  const img = await Jimp.read(frameStill(parsed.frames[1]))
  assert.deepEqual([img.bitmap.width, img.bitmap.height], [4, 4])
  assert.deepEqual([...img.bitmap.data.subarray(0, 4)], [0, 0, 255, 255])
})

test('a delta frame is rendered onto the full canvas, not as the small patch it is stored as', async () => {
  const frames = await renderAnimatedWebpFrames(PIL_DELTA)
  assert.equal(frames.length, 2)
  const first = await pixels(frames[0])
  const last = await pixels(frames[1])
  assert.deepEqual([first.width, first.height, last.width, last.height], [16, 16, 16, 16])
  assert.deepEqual(first.at(5, 5), [255, 0, 0, 255])
  assert.deepEqual(last.at(5, 5), [0, 0, 255, 255])
  assert.deepEqual(last.at(0, 0), [255, 0, 0, 255])
  assert.deepEqual(last.at(12, 12), [255, 0, 0, 255])
})

test('a frame marked dispose-to-background is cleared before the next one is drawn', async () => {
  const keep = animated(16, 16, [
    { still: RED16, w: 16, h: 16, ms: 100 },
    { still: BLUE4, x: 4, y: 4, w: 4, h: 4, ms: 300 },
  ])
  const dispose = animated(16, 16, [
    { still: RED16, w: 16, h: 16, ms: 100, dispose: true },
    { still: BLUE4, x: 4, y: 4, w: 4, h: 4, ms: 300 },
  ])
  const kept = await pixels((await renderAnimatedWebpFrames(keep)).at(-1)!)
  const cleared = await pixels((await renderAnimatedWebpFrames(dispose)).at(-1)!)
  assert.deepEqual(kept.at(0, 0), [255, 0, 0, 255])
  assert.equal(cleared.at(0, 0)[3], 0)
  assert.deepEqual(cleared.at(5, 5), [0, 0, 255, 255])
})

test('a translucent frame is blended over what is under it, or replaces it when blending is off', async () => {
  const frames = (blend: boolean) => animated(16, 16, [
    { still: RED16, w: 16, h: 16, ms: 100 },
    { still: HALF_BLUE4, x: 2, y: 2, w: 4, h: 4, ms: 300, blend },
  ])
  const blended = await pixels((await renderAnimatedWebpFrames(frames(true))).at(-1)!)
  const replaced = await pixels((await renderAnimatedWebpFrames(frames(false))).at(-1)!)
  assert.deepEqual(blended.at(3, 3), [127, 0, 128, 255])
  assert.deepEqual(replaced.at(3, 3), [0, 0, 255, 128])
})

test('the frames worth scanning are the first, the longest-lived and the last', () => {
  assert.deepEqual(pickFrameIndices([]), [])
  assert.deepEqual(pickFrameIndices([{ durationMs: 5 }]), [0])
  assert.deepEqual(pickFrameIndices([{ durationMs: 10 }, { durationMs: 20 }, { durationMs: 5 }]), [0, 1, 2])
  assert.deepEqual(pickFrameIndices([{ durationMs: 50 }, { durationMs: 20 }, { durationMs: 5 }]), [0, 2])
  const long = Array.from({ length: 100 }, (_, i) => ({ durationMs: i === 40 ? 9999 : 10 }))
  assert.deepEqual(pickFrameIndices(long, 30), [0, 29])
})

test('truncated, headerless and oversized animations render nothing instead of throwing', async () => {
  assert.equal(parseAnimatedWebp(PIL_DELTA.subarray(0, 30)), null)
  assert.deepEqual(await renderAnimatedWebpFrames(PIL_DELTA.subarray(0, 30)), [])
  assert.deepEqual(await renderAnimatedWebpFrames(Buffer.from('RIFF....WEBPVP8X' + 'x'.repeat(40))), [])
  const huge = animated(5000, 5000, [{ still: BLUE4, w: 4, h: 4, ms: 10 }])
  assert.ok(5000 * 5000 > MAX_CANVAS_PIXELS)
  assert.deepEqual(await renderAnimatedWebpFrames(huge), [])
})

const opts = { phashDistanceMax: 10, ocrScoreMin: 60 }

async function knownFromStill() {
  const hashes = (await evaluateImage(PATTERN64, [], opts)).hashes!
  return [{ id: 1, label: 'known scam', dhash: hashes.dhash, ahash: hashes.ahash, phash: hashes.phash }]
}

test('a known scam image saved as a one-frame animated webp is matched', async () => {
  const known = await knownFromStill()
  const result = await evaluateAttachment(animated(64, 64, [{ still: PATTERN64, w: 64, h: 64, ms: 100 }]), known, opts)
  assert.equal(result.imageMatched, true)
  assert.equal(result.flagged, true)
  assert.equal(result.decodeError, null)
})

test('a scam image hidden behind a one millisecond decoy frame is still matched', async () => {
  const known = await knownFromStill()
  const sneaky = animated(64, 64, [
    { still: RED4, w: 4, h: 4, ms: 1 },
    { still: PATTERN64, w: 64, h: 64, ms: 5000 },
  ])
  const result = await evaluateAttachment(sneaky, known, opts)
  assert.equal(result.imageMatched, true)
})

test('an ordinary still webp goes straight through and gives the same answer as before', async () => {
  const known = await knownFromStill()
  const direct = await evaluateImage(PATTERN64, known, opts)
  const viaAttachment = await evaluateAttachment(PATTERN64, known, opts)
  assert.deepEqual([viaAttachment.imageMatched, viaAttachment.flagged, viaAttachment.reason], [direct.imageMatched, direct.flagged, direct.reason])
})

test('an animated webp that cannot be unpacked is reported as unsupported', async () => {
  const result = await evaluateAttachment(PIL_DELTA.subarray(0, 60), [], opts)
  assert.equal(result.decodeError, 'animated webp is not supported')
})

test('an animation cut off after its first frame is still scanned as far as it goes', async () => {
  const frames = await renderAnimatedWebpFrames(PIL_DELTA.subarray(0, 100))
  assert.equal(frames.length, 1)
  const result = await evaluateAttachment(PIL_DELTA.subarray(0, 100), [], opts)
  assert.equal(result.decodeError, null)
})

test('an animation with nothing matching is not flagged', async () => {
  const known = await knownFromStill()
  const result = await evaluateAttachment(animated(16, 16, [{ still: RED16, w: 16, h: 16, ms: 100 }]), known, opts)
  assert.equal(result.flagged, false)
  assert.equal(result.decodeError, null)
})
