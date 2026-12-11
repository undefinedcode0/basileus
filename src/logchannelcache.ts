// null means "no log channel is configured or it could not be found", undefined means nothing is known yet
export class LogChannelCache<T extends { id: string }> {
  private found = new Map<string, T | null>()
  private missingUntil = new Map<string, number>()

  constructor(
    private missingTtlMs = 60_000,
    private now: () => number = Date.now,
  ) {}

  get(key: string): T | null | undefined {
    if (this.found.has(key)) return this.found.get(key) as T | null
    const until = this.missingUntil.get(key)
    if (until === undefined) return undefined
    if (until > this.now()) return null
    this.missingUntil.delete(key)
    return undefined
  }

  set(key: string, value: T | null): void {
    this.found.set(key, value)
    this.missingUntil.delete(key)
  }

  // a failed lookup is remembered briefly, so a missing channel costs one API call a minute instead of one per event
  markMissing(key: string): void {
    this.missingUntil.set(key, this.now() + this.missingTtlMs)
  }

  invalidateGuild(guildId: string): void {
    const prefix = `${guildId}:`
    for (const key of [...this.found.keys()]) if (key.startsWith(prefix)) this.found.delete(key)
    for (const key of [...this.missingUntil.keys()]) if (key.startsWith(prefix)) this.missingUntil.delete(key)
  }

  invalidateChannel(channelId: string): void {
    for (const [key, value] of [...this.found]) if (value?.id === channelId) this.found.delete(key)
  }
}
