// decoding and resizing are synchronous and can take seconds, so they run off the main thread
import { parentPort } from 'node:worker_threads'
import { renderAnimatedWebpFrames } from './animated-webp.js'
import { hashImage, prepareForOcr } from './antiscam.js'
import { asBuffer, type ImageJob, type ImageReply } from './image-jobs.js'

async function handle(job: ImageJob): Promise<unknown> {
  const data = asBuffer(job.data)
  if (job.op === 'hash') return hashImage(data)
  if (job.op === 'prepare') return prepareForOcr(data, { binarize: job.binarize })
  return renderAnimatedWebpFrames(data)
}

parentPort!.on('message', (job: ImageJob) => {
  handle(job).then(
    (result) => parentPort!.postMessage({ ok: true, result } satisfies ImageReply),
    (err) => parentPort!.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies ImageReply),
  )
})
