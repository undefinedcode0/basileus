import { Worker } from 'node:worker_threads'

// import.meta.resolve (not a raw constructed path) so this resolves correctly
// both compiled (dist/regex-worker.js, real file, plain Node resolution) and
// under tsx for tests/dev (dist/regex-worker.js doesn't exist yet, but tsx's
// loader intercepts the resolution and falls back to the real regex-worker.ts
// right next to it - the same fallback regular `import` statements get, which
// a raw string path handed to `new Worker()` does NOT get on its own).
const WORKER_PATH = new URL(import.meta.resolve('./regex-worker.js'))
// generous relative to a safe pattern's real worst-case time but tiny relative to how long a
// genuinely catastrophic pattern stays hung (seconds, with no upper bound) - there's a wide,
// unambiguous gap between those two cases to sit a threshold in. the clock starts when the
// worker reports it is running, so a slow thread start on a busy machine is never mistaken for
// a slow pattern
const VALIDATION_TIMEOUT_MS = 600
const STARTUP_TIMEOUT_MS = 5000
const MAX_PATTERN_LENGTH = 300

// g and y make a RegExp object stateful across repeated .test() calls (via
// lastIndex) when the compiled object is reused, which is exactly how live
// message filters are used here - reusing one compiled RegExp per filter
// across every message, not reconstructing it each time. Allowing those
// flags would be a correctness bug (alternating true/false on the same
// input), not just a style choice, so they're rejected outright.
const ALLOWED_FLAGS = new Set(['i', 'm', 's', 'u'])

export type RegexValidationResult = { safe: true } | { safe: false; reason: string }

// only tests pass these, to drive the timing logic with fake workers
export type ValidationOptions = { workerPath?: URL; validationTimeoutMs?: number; startupTimeoutMs?: number }

/**
 * Best-effort ReDoS protection, not a formal safety proof: syntax check,
 * length cap, a flag allowlist, then a battery of known ReDoS-triggering
 * inputs run in an isolated, killable worker thread. If the worker doesn't
 * respond within the timeout, the pattern is rejected as likely
 * catastrophic-backtracking-prone - the worker is terminated either way, so
 * a genuinely hung pattern never blocks the bot's own event loop while
 * being tested.
 */
export async function validateRegexSafety(
  source: string,
  flags: string,
  opts: ValidationOptions = {},
): Promise<RegexValidationResult> {
  if (source.length > MAX_PATTERN_LENGTH) {
    return { safe: false, reason: `Pattern is too long (max ${MAX_PATTERN_LENGTH} characters).` }
  }

  for (const f of flags) {
    if (!ALLOWED_FLAGS.has(f)) {
      return { safe: false, reason: `Flag "${f}" isn't allowed. Allowed flags: ${[...ALLOWED_FLAGS].join(', ')}.` }
    }
  }

  try {
    new RegExp(source, flags)
  } catch (err) {
    return { safe: false, reason: `Invalid regex syntax: ${(err as Error).message}` }
  }

  return new Promise((resolve) => {
    let settled = false
    const worker = new Worker(opts.workerPath ?? WORKER_PATH, { workerData: { source, flags } })
    let timer: NodeJS.Timeout

    const finish = (result: RegexValidationResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.terminate().catch(() => {})
      resolve(result)
    }

    timer = setTimeout(() => {
      finish({ safe: false, reason: 'The validation worker did not start in time. Try again in a moment.' })
    }, opts.startupTimeoutMs ?? STARTUP_TIMEOUT_MS)

    worker.on('message', (msg: RegexValidationResult | 'ready') => {
      if (msg === 'ready') {
        clearTimeout(timer)
        timer = setTimeout(() => {
          finish({
            safe: false,
            reason: 'Pattern took too long against stress-test input - likely catastrophic backtracking (ReDoS). Try a more specific pattern.',
          })
        }, opts.validationTimeoutMs ?? VALIDATION_TIMEOUT_MS)
        return
      }
      finish(msg)
    })
    worker.once('error', (err: Error) => finish({ safe: false, reason: `Validation worker crashed: ${err.message}` }))
  })
}
