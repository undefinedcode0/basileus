export const MOD_ACTION_WINDOW_MS = 10 * 60_000

export type AcquireResult = { ok: true } | { ok: false; used: number; retryAfterMs: number }

const SWEEP_ABOVE = 500

export class ActionLimiter {
  private hits = new Map<string, number[]>()
  private alerted = new Map<string, number>()

  constructor(private readonly windowMs = MOD_ACTION_WINDOW_MS) {}

  tryAcquire(key: string, limit: number, now: number): AcquireResult {
    if (limit <= 0) return { ok: true }
    if (this.hits.size > SWEEP_ABOVE) this.sweep(now)

    const live = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (live.length >= limit) {
      this.hits.set(key, live)
      return { ok: false, used: live.length, retryAfterMs: Math.max(1, live[0] + this.windowMs - now) }
    }
    live.push(now)
    this.hits.set(key, live)
    return { ok: true }
  }

  release(key: string): void {
    const list = this.hits.get(key)
    if (!list) return
    list.pop()
    if (!list.length) this.hits.delete(key)
  }

  shouldAlert(key: string, now: number): boolean {
    const last = this.alerted.get(key)
    if (last !== undefined && now - last < this.windowMs) return false
    this.alerted.set(key, now)
    if (this.alerted.size > SWEEP_ABOVE) {
      for (const [k, t] of this.alerted) if (now - t >= this.windowMs) this.alerted.delete(k)
    }
    return true
  }

  private sweep(now: number): void {
    for (const [key, list] of this.hits) {
      const live = list.filter((t) => now - t < this.windowMs)
      if (live.length) this.hits.set(key, live)
      else this.hits.delete(key)
    }
  }
}
