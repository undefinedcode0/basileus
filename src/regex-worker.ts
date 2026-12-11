// Runs inside an isolated worker thread (spawned by regex-safety.ts), never
// on the main thread. A catastrophically backtracking pattern hangs THIS
// thread, not the bot's event loop - the parent kills the whole thread on
// timeout rather than waiting for a result that may never come.
import { parentPort, workerData } from 'node:worker_threads'

// classic ReDoS-triggering shapes: long runs that almost-but-don't match,
// forcing a vulnerable pattern through exponential/polynomial backtracking.
// Not exhaustive - this is a stress test, not a formal proof of safety.
const ADVERSARIAL_INPUTS = [
  'a'.repeat(20) + '!',
  'a'.repeat(30) + '!',
  'a'.repeat(40) + '!',
  'a'.repeat(50) + '!',
  'ab'.repeat(25) + '!',
  'x'.repeat(200),
]

const { source, flags } = workerData as { source: string; flags: string }

// tells the parent the thread is up, so its stress-test clock starts here and not at spawn time
parentPort?.postMessage('ready')

// ambiguity only blows up on the characters the pattern itself repeats, so each
// literal it contains gets its own long failing run in addition to the fixed shapes
const own = [...new Set(source.match(/[a-z0-9]/gi) ?? [])].slice(0, 40)
const DERIVED_INPUTS = [...own.map((c) => c.repeat(32) + '!'), ' '.repeat(32) + '!', 'a '.repeat(25) + '!']

try {
  const re = new RegExp(source, flags)
  for (const input of [...ADVERSARIAL_INPUTS, ...DERIVED_INPUTS]) {
    re.test(input)
  }
  parentPort?.postMessage({ safe: true })
} catch (err) {
  parentPort?.postMessage({ safe: false, reason: `Regex error during testing: ${(err as Error).message}` })
}
