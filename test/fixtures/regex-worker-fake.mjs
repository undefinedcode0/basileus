// stands in for src/regex-worker.ts so the validator's timing can be tested without depending on
// how fast a real worker starts. the pattern handed to the validator picks the behavior
import { parentPort, workerData } from 'node:worker_threads'

const mode = workerData.source

if (mode === 'slow-start') {
  setTimeout(() => {
    parentPort.postMessage('ready')
    parentPort.postMessage({ safe: true })
  }, 300)
} else if (mode === 'hangs-after-ready') {
  parentPort.postMessage('ready')
  for (;;) { /* a pattern stuck backtracking */ }
} else if (mode === 'never-ready') {
  setInterval(() => {}, 1000)
} else if (mode === 'crash') {
  throw new Error('kaboom')
}
