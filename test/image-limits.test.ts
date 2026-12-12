import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { computeAllHashes, evaluateImage, terminateOcrWorker } from '../src/antiscam.js'
import { inspectImage, MAX_DECODE_PIXELS } from '../src/image-inspect.js'
import { imageJob, JobQueue } from '../src/image-jobs.js'
import { Jimp } from '../src/jimp.js'

after(() => terminateOcrWorker())

const image = async (mime: 'image/png' | 'image/jpeg' | 'image/bmp' | 'image/gif') =>
  Buffer.from(await new Jimp({ width: 40, height: 30, color: 0x336699ff }).getBuffer(mime))

test('common formats pass the header check and still hash', async () => {
  for (const mime of ['image/png', 'image/jpeg', 'image/bmp', 'image/gif'] as const) {
    const buf = await image(mime)
    assert.ok('data' in inspectImage(buf), mime)
    assert.equal((await computeAllHashes(buf)).dhash.length, 16, mime)
  }
})

test('a small png declaring huge dimensions is refused before decoding', async () => {
  const bomb = await image('image/png')
  bomb.writeUInt32BE(30_000, 16)
  bomb.writeUInt32BE(30_000, 20)
  assert.ok(30_000 * 30_000 > MAX_DECODE_PIXELS)
  const result = await evaluateImage(bomb, [], { phashDistanceMax: 10, ocrScoreMin: 60 })
  assert.equal(result.decodeError, 'image has too many pixels')
  assert.equal(result.ocrText, '')
})

test('unknown formats never reach a decoder', () => {
  assert.deepEqual(inspectImage(Buffer.from('II*\0 tiff or anything else')), { error: 'unsupported image format' })
  assert.deepEqual(inspectImage(Buffer.alloc(0)), { error: 'unsupported image format' })
})

test('only the first gif frame is kept for decoding', async () => {
  const one = await image('image/gif')
  const frameStart = one.indexOf(Buffer.from([0x2c, 0, 0, 0, 0, 40, 0, 30, 0]))
  assert.ok(frameStart > 0)
  const frame = one.subarray(frameStart, one.length - 1)
  const many = Buffer.concat([one.subarray(0, one.length - 1), ...Array.from({ length: 50 }, () => frame), Buffer.from([0x3b])])
  const seen = inspectImage(many)
  assert.ok('data' in seen)
  assert.ok(seen.data.length <= one.length)
})

test('a full queue refuses new jobs and recovers', async () => {
  const queue = new JobQueue(2)
  let release!: () => void
  const held = queue.run(() => new Promise<void>((resolve) => (release = resolve)))
  const next = queue.run(async () => 'next')
  await assert.rejects(queue.run(async () => 'extra'), /queue full/)
  await new Promise((resolve) => setImmediate(resolve))
  release()
  await held
  assert.equal(await next, 'next')
  assert.equal(await queue.run(async () => 'after'), 'after')
})

test('a timed out image job is killed and the next one still runs', async () => {
  const data = await image('image/png')
  await assert.rejects(imageJob({ op: 'hash', data }, 1), /timed out/)
  await assert.doesNotReject(imageJob({ op: 'hash', data }))
})
