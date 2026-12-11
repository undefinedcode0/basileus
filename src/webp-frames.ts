export type WebpFrame = {
  x: number
  y: number
  width: number
  height: number
  durationMs: number
  blend: boolean
  disposeToBackground: boolean
  data: Buffer
}

export type AnimatedWebp = { width: number; height: number; frames: WebpFrame[] }

const RIFF_HEADER_BYTES = 12
const MAX_PARSED_FRAMES = 1000
export const MAX_RENDERED_FRAMES = 30

const u24 = (b: Buffer, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)

// the VP8X header's flag byte has the animation bit set; libwebp's still decoder rejects those files
export function isAnimatedWebp(data: Buffer): boolean {
  return data.length > 20 && data.toString('ascii', 8, 16) === 'WEBPVP8X' && (data[20] & 0x02) !== 0
}

export function parseAnimatedWebp(data: Buffer): AnimatedWebp | null {
  if (!isAnimatedWebp(data) || data.toString('ascii', 0, 4) !== 'RIFF') return null
  let width = 0
  let height = 0
  const frames: WebpFrame[] = []
  let at = RIFF_HEADER_BYTES
  while (at + 8 <= data.length && frames.length < MAX_PARSED_FRAMES) {
    const tag = data.toString('ascii', at, at + 4)
    const size = data.readUInt32LE(at + 4)
    const start = at + 8
    const end = start + size
    if (end > data.length) break
    if (tag === 'VP8X' && size >= 10) {
      width = 1 + u24(data, start + 4)
      height = 1 + u24(data, start + 7)
    } else if (tag === 'ANMF' && size > 16) {
      const flags = data[start + 15]
      frames.push({
        x: 2 * u24(data, start),
        y: 2 * u24(data, start + 3),
        width: 1 + u24(data, start + 6),
        height: 1 + u24(data, start + 9),
        durationMs: u24(data, start + 12),
        blend: (flags & 0x02) === 0,
        disposeToBackground: (flags & 0x01) !== 0,
        data: data.subarray(start + 16, end),
      })
    }
    at = end + (size & 1)
  }
  return width && height && frames.length ? { width, height, frames } : null
}

// one frame's image data wrapped as a standalone still webp that the ordinary decoder can read
export function frameStill(frame: WebpFrame): Buffer {
  const first = frame.data.toString('ascii', 0, 4)
  const hasAlpha = first === 'ALPH' || first === 'VP8L'
  const vp8x = Buffer.alloc(18)
  vp8x.write('VP8X', 0, 'ascii')
  vp8x.writeUInt32LE(10, 4)
  vp8x[8] = hasAlpha ? 0x10 : 0
  vp8x.writeUIntLE(frame.width - 1, 12, 3)
  vp8x.writeUIntLE(frame.height - 1, 15, 3)
  const padding = frame.data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8x, frame.data, padding])
  const header = Buffer.alloc(8)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(body.length, 4)
  return Buffer.concat([header, body])
}

// what a viewer sees first, what stays on screen longest, and where the animation ends up
export function pickFrameIndices(frames: Array<Pick<WebpFrame, 'durationMs'>>, limit = MAX_RENDERED_FRAMES): number[] {
  const n = Math.min(frames.length, limit)
  if (n === 0) return []
  let longest = 0
  for (let i = 1; i < n; i++) if (frames[i].durationMs > frames[longest].durationMs) longest = i
  return [...new Set([0, longest, n - 1])].sort((a, b) => a - b)
}
