import { Status, type Client } from 'discord.js'

export function heartbeatUrl(): string | null {
  const raw = (process.env.HEARTBEAT_URL ?? '').trim()
  return /^https?:\/\/[^\s/]+(\/\S*)?$/.test(raw) ? raw : null
}

export function buildHeartbeat(base: string, up: boolean, pingMs: number): string {
  const url = new URL(base)
  url.searchParams.set('status', up ? 'up' : 'down')
  url.searchParams.set('msg', up ? 'OK' : 'gateway not ready')
  if (pingMs >= 0) url.searchParams.set('ping', String(Math.round(pingMs)))
  else url.searchParams.delete('ping')
  return url.toString()
}

export function startHeartbeat(client: Client, intervalMs = 60_000) {
  const base = heartbeatUrl()
  if (!base) return
  let failing = false
  const tick = () => {
    const up = client.isReady() && client.ws.status === Status.Ready
    fetch(buildHeartbeat(base, up, client.ws.ping), { signal: AbortSignal.timeout(10_000) })
      .then(() => {
        if (failing) console.log('[heartbeat] reachable again')
        failing = false
      })
      .catch((err: Error) => {
        if (!failing) console.error('[heartbeat] failed:', err.message)
        failing = true
      })
  }
  tick()
  setInterval(tick, intervalMs).unref()
}
