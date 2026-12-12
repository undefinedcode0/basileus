// reads dimensions from the header so nothing gets decoded before its size is known
export const MAX_DECODE_PIXELS = 16_000_000

export type Inspected = { data: Buffer } | { error: string }

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const u24 = (b: Buffer, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)

function pngPixels(b: Buffer): number {
  let max = 0
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    if (b.toString('ascii', at + 4, at + 8) === 'IHDR' && at + 16 <= b.length) {
      max = Math.max(max, b.readUInt32BE(at + 8) * b.readUInt32BE(at + 12))
    }
  }
  return max
}

function jpegPixels(b: Buffer): number {
  let max = 0
  let at = 2
  while (at + 4 <= b.length) {
    const marker = b[at + 1]
    if (b[at] !== 0xff || marker === 0xff) {
      at++
      continue
    }
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      at += 2
      continue
    }
    if (marker === 0xda) break
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isFrame && at + 9 <= b.length) max = Math.max(max, b.readUInt16BE(at + 5) * b.readUInt16BE(at + 7))
    at += 2 + b.readUInt16BE(at + 2)
  }
  return max
}

function bmpPixels(b: Buffer): number {
  if (b.length < 26) return 0
  if (b.readUInt32LE(14) === 12) return b.readUInt16LE(18) * b.readUInt16LE(20)
  return Math.abs(b.readInt32LE(18)) * Math.abs(b.readInt32LE(22))
}

function webpPixels(b: Buffer): number {
  let max = 0
  let at = 12
  while (at + 8 <= b.length) {
    const tag = b.toString('ascii', at, at + 4)
    const size = b.readUInt32LE(at + 4)
    const d = at + 8
    if (tag === 'VP8X' && d + 10 <= b.length) {
      max = Math.max(max, (1 + u24(b, d + 4)) * (1 + u24(b, d + 7)))
    } else if (tag === 'VP8 ' && d + 10 <= b.length) {
      max = Math.max(max, (b.readUInt16LE(d + 6) & 0x3fff) * (b.readUInt16LE(d + 8) & 0x3fff))
    } else if (tag === 'VP8L' && d + 5 <= b.length) {
      const bits = b.readUInt32LE(d + 1)
      max = Math.max(max, (1 + (bits & 0x3fff)) * (1 + ((bits >>> 14) & 0x3fff)))
    }
    at = d + size + (size & 1)
  }
  return max
}

// the gif decoder expands every frame, only the first is ever looked at, so the rest is cut off
function firstGifFrame(b: Buffer): { pixels: number; data: Buffer } | null {
  if (b.length < 13) return null
  const colorTable = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0)
  const screen = b.readUInt16LE(6) * b.readUInt16LE(8)
  let at = 13 + colorTable(b[10])
  const skipBlocks = () => {
    while (at < b.length && b[at] !== 0) at += 1 + b[at]
    at++
  }
  while (at < b.length) {
    if (b[at] === 0x21) {
      at += 2
      skipBlocks()
    } else if (b[at] === 0x2c && at + 10 <= b.length) {
      const pixels = Math.max(screen, b.readUInt16LE(at + 5) * b.readUInt16LE(at + 7))
      at += 10 + colorTable(b[at + 9]) + 1
      skipBlocks()
      return { pixels, data: Buffer.concat([b.subarray(0, at), Buffer.from([0x3b])]) }
    } else {
      break
    }
  }
  return null
}

function measure(b: Buffer): { pixels: number; data: Buffer } | null {
  if (b.subarray(0, 8).equals(PNG_SIGNATURE)) return { pixels: pngPixels(b), data: b }
  if (b[0] === 0xff && b[1] === 0xd8) return { pixels: jpegPixels(b), data: b }
  if (b.toString('ascii', 0, 2) === 'BM') return { pixels: bmpPixels(b), data: b }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return { pixels: webpPixels(b), data: b }
  const sig = b.toString('ascii', 0, 6)
  if (sig === 'GIF87a' || sig === 'GIF89a') return firstGifFrame(b)
  return null
}

export function inspectImage(b: Buffer): Inspected {
  const found = measure(b)
  if (!found?.pixels) return { error: 'unsupported image format' }
  if (found.pixels > MAX_DECODE_PIXELS) return { error: 'image has too many pixels' }
  return { data: found.data }
}
