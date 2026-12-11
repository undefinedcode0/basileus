import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withSuppressedNoise } from '../src/util.js'
import { OCR_NOISE } from '../src/antiscam.js'

const NOISE = [/^Warning in \w+:/, /^Info in \w+:/]

test('matching lines are suppressed, non-matching lines pass through', async () => {
  let seen = ''
  const original = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: any) => {
    seen += typeof chunk === 'string' ? chunk : String(chunk)
    return true
  }) as any
  try {
    await withSuppressedNoise(NOISE, async () => {
      process.stdout.write('Warning in gifToPix: there are 18 images\n')
      process.stdout.write('this is a real log line\n')
      process.stdout.write('Info in pixReadStreamPng: transparency stuff\n')
    })
  } finally {
    process.stdout.write = original
  }
  assert.ok(!seen.includes('gifToPix'), 'Leptonica warning should be suppressed')
  assert.ok(!seen.includes('pixReadStreamPng'), 'Leptonica info line should be suppressed')
  assert.ok(seen.includes('this is a real log line'), 'non-matching output must still pass through')
})

test('process.stdout.write is restored to the true original after a single call', async () => {
  const before = process.stdout.write
  await withSuppressedNoise(NOISE, async () => {
    assert.notEqual(process.stdout.write, before, 'should be patched during the call')
  })
  assert.equal(process.stdout.write, before, 'must be restored after the call')
})

test('an error inside the wrapped call still restores stdout (finally semantics)', async () => {
  const before = process.stdout.write
  await assert.rejects(
    withSuppressedNoise(NOISE, async () => {
      throw new Error('boom')
    }),
  )
  assert.equal(process.stdout.write, before, 'must restore even when fn() throws')
})

test('overlapping (non-nested) concurrent calls restore the true original regardless of completion order', async () => {
  const before = process.stdout.write

  let resolveA: () => void
  let resolveB: () => void
  const aGate = new Promise<void>((r) => (resolveA = r))
  const bGate = new Promise<void>((r) => (resolveB = r))

  // A starts, then B starts while A is still in-flight (overlap), then B
  // finishes BEFORE A - the exact completion-order case that breaks a naive
  // capture/restore-the-previous-value implementation
  const callA = withSuppressedNoise(NOISE, async () => {
    await aGate
  })
  await new Promise((r) => setTimeout(r, 0)) // let A's patch apply
  assert.notEqual(process.stdout.write, before, 'patched once A has started')

  const callB = withSuppressedNoise(NOISE, async () => {
    await bGate
  })
  await new Promise((r) => setTimeout(r, 0)) // let B start while A is still active

  resolveB!()
  await callB // B finishes first
  assert.notEqual(process.stdout.write, before, 'must STILL be patched - A is still active')

  resolveA!()
  await callA // A finishes last

  assert.equal(process.stdout.write, before, 'must be the true original after BOTH complete, not a stale patch')
})

test('three overlapping calls, middle one finishes last - still restores cleanly', async () => {
  const before = process.stdout.write
  const gates: Array<() => void> = []
  const make = () =>
    withSuppressedNoise(NOISE, async () => {
      await new Promise<void>((r) => gates.push(r))
    })

  const a = make()
  await new Promise((r) => setTimeout(r, 0))
  const b = make()
  await new Promise((r) => setTimeout(r, 0))
  const c = make()
  await new Promise((r) => setTimeout(r, 0))

  // finish in order: a, c, b (b, the middle one to start, finishes last)
  gates[0]()
  await a
  gates[2]()
  await c
  assert.notEqual(process.stdout.write, before, 'still patched - b is still active')
  gates[1]()
  await b

  assert.equal(process.stdout.write, before, 'restored to the true original once all three complete')
})

test('OCR_NOISE matches the known benign tesseract and leptonica lines but not real errors', () => {
  const noisy = [
    'Image too small to scale!! (2x36 vs min width of 3)\n',
    'Line cannot be recognized!!\n',
    'Warning in gifToPix: there are 18 images\n',
    'Info in pixReadStreamPng: transparency stuff\n',
    'Detected 16 diacritics\n',
    'Estimating resolution as 114\n',
    'Error in boxClipToRectangle: box outside rectangle\n',
    'Error in pixScanForForeground: invalid box\n',
    'Error in pixRead: pix not read\n',
    'Error in pixReadStream: Unknown format: no pix returned\n',
    'Image file /input cannot be read!\n',
    'libpng warning: eXIf: duplicate\n',
    'libpng warning: iCCP: known incorrect sRGB profile\n',
    'Error in pixReadStream: webp: no pix returned\n',
  ]
  for (const line of noisy) assert.ok(OCR_NOISE.some((p) => p.test(line)), line)
  for (const line of ['Error in pixRender: something else entirely\n', 'Error: connection refused\n', 'ocr finished in 120ms\n', 'libpng error: Not a PNG file\n']) {
    assert.ok(!OCR_NOISE.some((p) => p.test(line)), line)
  }
})