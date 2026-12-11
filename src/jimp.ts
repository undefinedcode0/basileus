import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createJimp } from '@jimp/core'
import { defaultFormats, defaultPlugins } from 'jimp'
import decodeWebp, { init as initWebpDecoder } from '@jsquash/webp/decode.js'
import { isAnimatedWebp } from './webp-frames.js'

type Bitmap = { data: Buffer; width: number; height: number }

declare const WebAssembly: { compile(bytes: Uint8Array): Promise<any> }

let decoderReady: Promise<void> | null = null

// the codec's own loader fetch()es its wasm by file url, which node's fetch rejects,
// so the binary is compiled from disk and handed over
function loadWebpDecoder(): Promise<void> {
  decoderReady ??= (async () => {
    const wasm = await readFile(createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm'))
    await initWebpDecoder(await WebAssembly.compile(wasm))
  })().catch((err) => {
    decoderReady = null
    throw err
  })
  return decoderReady
}

function webp() {
  return {
    mime: 'image/webp' as const,
    hasAlpha: true,
    encode: (): Buffer => {
      throw new Error('webp encoding is not supported')
    },
    decode: async (data: Buffer): Promise<Bitmap> => {
      await loadWebpDecoder()
      const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
      let img
      try {
        img = await decodeWebp(copy)
      } catch (err) {
        throw isAnimatedWebp(data) ? new Error('animated webp is not supported') : err
      }
      return { data: Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength), width: img.width, height: img.height }
    },
  }
}

export const Jimp = createJimp({ formats: [...defaultFormats, webp], plugins: defaultPlugins })