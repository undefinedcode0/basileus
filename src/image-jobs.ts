import { Worker } from 'node:worker_threads'

// runs jobs one at a time and refuses new ones past the limit, so a flood can't pile up buffers
export class JobQueue {
  private tail: Promise<unknown> = Promise.resolve()
  private pending = 0

  constructor(private max: number) {}

  run<T>(job: () => Promise<T>): Promise<T> {
    if (this.pending >= this.max) return Promise.reject(new Error('image queue full'))
    this.pending++
    const run = this.tail.then(job).finally(() => this.pending--)
    this.tail = run.catch(() => {})
    return run
  }
}

export type ImageJob = { op: 'hash'; data: Buffer } | { op: 'prepare'; data: Buffer; binarize: boolean } | { op: 'frames'; data: Buffer }

export type ImageReply = { ok: true; result: unknown } | { ok: false; error: string }

const WORKER_PATH = new URL(import.meta.resolve('./image-worker.js'))
const JOB_TIMEOUT_MS = 20_000
const queue = new JobQueue(50)
let worker: Worker | null = null

function spawn(): Worker {
  const w = new Worker(WORKER_PATH)
  w.on('error', (err) => console.error('[antiscam] image worker crashed:', err))
  w.on('exit', () => {
    if (worker === w) worker = null
  })
  return w
}

function send(job: ImageJob, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const w = (worker ??= spawn())
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      w.off('message', onMessage)
      w.off('exit', onExit)
      w.unref()
      settle()
    }
    const onMessage = (reply: ImageReply) => finish(() => (reply.ok ? resolve(reply.result) : reject(new Error(reply.error))))
    const onExit = () => finish(() => reject(new Error('image worker exited')))
    const timer = setTimeout(() => {
      if (worker === w) worker = null
      w.terminate().catch(() => {})
      finish(() => reject(new Error('image job timed out')))
    }, timeoutMs)
    w.on('message', onMessage)
    w.on('exit', onExit)
    w.postMessage(job)
  })
}

export function imageJob<T>(job: ImageJob, timeoutMs = JOB_TIMEOUT_MS): Promise<T> {
  return queue.run(() => send(job, timeoutMs)) as Promise<T>
}

export const asBuffer = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength)
