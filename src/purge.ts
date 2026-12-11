import { Collection, Message, TextChannel } from "discord.js";

const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;

export type PurgeOptions = {
  amount: number;
  userId?: string;
  includePinned: boolean;
  deleteOld: boolean; // if true, individually deletes >14d messages (slow)
};

export type PurgeResult = {
  deleted: number;
  bulkDeleted: number;
  individuallyDeleted: number;
  skippedPinned: number;
  skippedOld: number;
  scanned: number;
  hitRateLimitLikely: boolean;
  bulkDeleteFailed: boolean; // a bulk delete call itself threw - stopped early, not just rate-limited
  fetchFailed: boolean; // fetching a page of history threw - stopped early, what was already deleted is still reported
  messages: Message[];
};

export async function purgeMessages(
  channel: TextChannel,
  opts: PurgeOptions,
): Promise<PurgeResult> {
  const now = Date.now();

  let deleted = 0;
  let bulkDeleted = 0;
  let individuallyDeleted = 0;
  let skippedPinned = 0;
  let skippedOld = 0;
  let scanned = 0;
  const messages: Message[] = [];

  // Cursor pagination so we can go back in history.
  let beforeId: string | undefined = undefined;

  // Hard stop so you can't accidentally scan the entire channel forever.
  // 250 pages * 100 = 25,000 messages scanned.
  const MAX_PAGES = 250;
  let pages = 0;

  // Individual deletes trigger rate limits quickly.
  let hitRateLimitLikely = false;
  let bulkDeleteFailed = false;
  let fetchFailed = false;

  while (deleted < opts.amount && pages < MAX_PAGES) {
    pages++;
    
    const options: { limit: number; before?: string } = { limit: 100 };
    if (beforeId) options.before = beforeId;
    
    let page: Collection<string, Message<boolean>>;
    try {
      page = (await channel.messages.fetch(options)) as Collection<string, Message<boolean>>;
    } catch (err) {
      console.error('[purge] could not fetch the next page, stopping:', err);
      fetchFailed = true;
      break;
    }
    if (page.size === 0) break;
    
    scanned += page.size;
    
    // get oldest safely using first() as initial value
    const oldest = page.reduce(
      (min: Message<boolean>, m: Message<boolean>) =>
        m.createdTimestamp < min.createdTimestamp ? m : min,
      page.first()!,
    );
    beforeId = oldest.id;

    // Filter candidates
    let candidates: Collection<string, Message> = page;

    if (!opts.includePinned) {
      const beforeCount = candidates.size;
      candidates = candidates.filter((m) => !m.pinned);
      skippedPinned += beforeCount - candidates.size;
    }

    if (opts.userId) {
      candidates = candidates.filter((m) => m.author.id === opts.userId);
    }

    if (candidates.size === 0) continue;

    // Split into fresh vs old (bulk delete only works on fresh)
    const fresh = candidates.filter(
      (m) => now - m.createdTimestamp < TWO_WEEKS_MS,
    );
    const old = candidates.filter(
      (m) => now - m.createdTimestamp >= TWO_WEEKS_MS,
    );

    // Bulk delete fresh first
    if (fresh.size > 0 && deleted < opts.amount) {
      const take = Math.min(100, opts.amount - deleted);
      const batch = fresh.first(take);
      const ids = batch.map((m) => m.id);

      try {
        // filterOld=true makes discord.js ignore too-old messages in the input
        const deletedCollection = await channel.bulkDelete(ids, true);
        bulkDeleted += deletedCollection.size;
        deleted += deletedCollection.size;
        messages.push(...batch.filter((m) => deletedCollection.has(m.id)));
      } catch {
        // permission revoked mid-run, a message in the batch was deleted out
        // from under us, or a rate limit - whatever it is, further bulk
        // deletes will likely fail the same way, so stop here and report
        // exactly what was accomplished rather than throwing uncaught
        bulkDeleteFailed = true;
        break;
      }
    }

    if (deleted >= opts.amount) break;

    // Old messages: either skip or delete individually
    if (old.size > 0) {
      if (!opts.deleteOld) {
        // Only count what we would have actually tried to delete within budget
        const wouldHaveTaken = Math.min(old.size, opts.amount - deleted)
        skippedOld += wouldHaveTaken
        continue
      }

      // Individual deletion is slow. Don't try to delete 100 old messages in one go.
      // Keep it small to avoid hammering rate limits.
      const maxPerPage = 10;
      const take = Math.min(maxPerPage, opts.amount - deleted);
      const toDelete = old.first(take);

      for (const m of toDelete) {
        try {
          await m.delete();
          messages.push(m);
          individuallyDeleted++;
          deleted++;
          // small delay helps with rate limits (still not perfect)
          await sleep(350);
        } catch {
          // permissions, already deleted, or rate limited
          hitRateLimitLikely = true;
        }

        if (deleted >= opts.amount) break;
      }
    }
  }

  return {
    deleted,
    bulkDeleted,
    individuallyDeleted,
    skippedPinned,
    skippedOld,
    scanned,
    hitRateLimitLikely,
    bulkDeleteFailed,
    fetchFailed,
    messages,
  };
}

function sleep(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}