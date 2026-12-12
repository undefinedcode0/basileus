import { inspectImage } from './image-inspect.js'
import { Jimp } from './jimp.js'
import { frameStill, parseAnimatedWebp, pickFrameIndices, type WebpFrame } from './webp-frames.js'

// the canvas is held as raw rgba, so this bounds the memory a hostile header can ask for
export const MAX_CANVAS_PIXELS = 16_000_000

function clearRect(canvas: Buffer, cw: number, ch: number, f: WebpFrame) {
  for (let y = Math.max(0, f.y); y < Math.min(ch, f.y + f.height); y++) {
    const from = (y * cw + Math.max(0, f.x)) * 4
    const to = (y * cw + Math.min(cw, f.x + f.width)) * 4
    canvas.fill(0, from, to)
  }
}

function composite(canvas: Buffer, cw: number, ch: number, src: Buffer, sw: number, sh: number, ox: number, oy: number, blend: boolean) {
  for (let y = 0; y < sh; y++) {
    const cy = oy + y
    if (cy < 0 || cy >= ch) continue
    for (let x = 0; x < sw; x++) {
      const cx = ox + x
      if (cx < 0 || cx >= cw) continue
      const s = (y * sw + x) * 4
      const d = (cy * cw + cx) * 4
      const sa = src[s + 3]
      const da = canvas[d + 3]
      if (blend && sa === 0) continue
      if (!blend || sa === 255 || da === 0) {
        canvas[d] = src[s]
        canvas[d + 1] = src[s + 1]
        canvas[d + 2] = src[s + 2]
        canvas[d + 3] = sa
        continue
      }
      const outA = sa + Math.floor((da * (255 - sa)) / 255)
      for (let c = 0; c < 3; c++) {
        canvas[d + c] = Math.round((src[s + c] * sa + (canvas[d + c] * da * (255 - sa)) / 255) / outA)
      }
      canvas[d + 3] = outA
    }
  }
}

// png snapshots of the full canvas at the frames worth scanning, honoring each frame's
// offset, blending and disposal, so a delta frame is seen as the picture it completes
export async function renderAnimatedWebpFrames(data: Buffer): Promise<Buffer[]> {
  const parsed = parseAnimatedWebp(data)
  if (!parsed || parsed.width * parsed.height > MAX_CANVAS_PIXELS) return []
  const { width, height, frames } = parsed
  const wanted = new Set(pickFrameIndices(frames))
  const last = Math.max(...wanted)
  const canvas = Buffer.alloc(width * height * 4)
  const out: Buffer[] = []

  for (let i = 0; i <= last; i++) {
    if (i > 0 && frames[i - 1].disposeToBackground) clearRect(canvas, width, height, frames[i - 1])
    const frame = frames[i]
    try {
      const still = inspectImage(frameStill(frame))
      if ('error' in still) break
      const img = await Jimp.read(still.data)
      composite(canvas, width, height, img.bitmap.data, img.bitmap.width, img.bitmap.height, frame.x, frame.y, frame.blend)
      if (wanted.has(i)) out.push(await new Jimp({ data: Buffer.from(canvas), width, height }).getBuffer('image/png'))
    } catch {
      break
    }
  }
  return out
}
