export type ScheduledRow = {
  id: number
  guild_id: string
  user_id: string | null
  action: string
  execute_at_ms: number
  payload: string | null
  attempts: number
}

export type SchedulerStore = {
  listDue: (nowMs: number, limit: number) => ScheduledRow[]
  complete: (id: number) => void
  retryAt: (id: number, atMs: number, error: string) => void
  fail: (id: number, error: string) => void
}

export type ScheduledHandler = (row: ScheduledRow) => Promise<void>

export type SchedulerDeps = {
  store: SchedulerStore
  handlers: Record<string, ScheduledHandler>
  onFail?: (row: ScheduledRow, error: string) => void | Promise<void>
  now?: () => number
  pollMs?: number
  batchSize?: number
  maxAttempts?: number
  baseBackoffMs?: number
  maxBackoffMs?: number
}

export function backoffMs(attempts: number, base: number, max: number): number {
  return Math.min(base * 2 ** attempts, max)
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

// polls the store for rows that are due and hands each to the handler for its action. rows
// that were due while the bot was down run on the first tick after startup. a throwing
// handler is retried with backoff, then marked failed so it stops looping
export class Scheduler {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private readonly now: () => number
  private readonly pollMs: number
  private readonly batchSize: number
  private readonly maxAttempts: number
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number

  constructor(private deps: SchedulerDeps) {
    this.now = deps.now ?? Date.now
    this.pollMs = deps.pollMs ?? 15_000
    this.batchSize = deps.batchSize ?? 25
    this.maxAttempts = deps.maxAttempts ?? 5
    this.baseBackoffMs = deps.baseBackoffMs ?? 60_000
    this.maxBackoffMs = deps.maxBackoffMs ?? 3_600_000
  }

  start(): void {
    if (this.timer) return
    void this.tick()
    this.timer = setInterval(() => void this.tick(), this.pollMs)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick(): Promise<number> {
    if (this.running) return 0
    this.running = true
    let handled = 0
    try {
      for (;;) {
        const due = this.deps.store.listDue(this.now(), this.batchSize)
        if (!due.length) break
        let progressed = false
        for (const row of due) {
          if (await this.runRow(row)) progressed = true
          handled++
        }
        // rows pushed back by a retry can still be "due" in the same pass, so stop once a batch settles nothing
        if (!progressed || due.length < this.batchSize) break
      }
    } finally {
      this.running = false
    }
    return handled
  }

  private async runRow(row: ScheduledRow): Promise<boolean> {
    const handler = this.deps.handlers[row.action]
    if (!handler) {
      this.deps.store.fail(row.id, `no handler for action "${row.action}"`)
      await this.notifyFail(row, `no handler for action "${row.action}"`)
      return true
    }
    try {
      await handler(row)
      this.deps.store.complete(row.id)
      return true
    } catch (err) {
      const message = errorText(err)
      if (row.attempts + 1 >= this.maxAttempts) {
        this.deps.store.fail(row.id, message)
        await this.notifyFail(row, message)
        return true
      }
      this.deps.store.retryAt(row.id, this.now() + backoffMs(row.attempts, this.baseBackoffMs, this.maxBackoffMs), message)
      return false
    }
  }

  private async notifyFail(row: ScheduledRow, error: string): Promise<void> {
    try {
      await this.deps.onFail?.(row, error)
    } catch {
      // a failing notifier must never take the scheduler down
    }
  }
}
