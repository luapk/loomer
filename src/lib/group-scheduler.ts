/**
 * Runs a board's shot groups several at a time.
 *
 * Three behaviours matter here and none of them is "Promise.all":
 *
 *   Warm start   The first group runs alone until it has started producing
 *                text. Every group sends the same script and plan behind a
 *                cache breakpoint; a cache entry only exists once the first
 *                request has been accepted, so starting them all together
 *                makes every one of them pay full price for it.
 *
 *   Backing off  A rate-limit result halves the concurrency for the rest of
 *                the run rather than failing the board. Slower is recoverable;
 *                a board with a hole in it is not.
 *
 *   Retrying     A group that comes back short is run again for its missing
 *                shots, a bounded number of times.
 *
 *   Waiting      'busy' means someone else is already writing this group —
 *                the same board open in another tab, or this tab before it
 *                was reloaded. It is asked again shortly rather than written
 *                twice, and the wait does not use up one of its tries.
 *
 * Generic over the item so it can be tested without a network.
 */

export type GroupOutcome = 'done' | 'retry' | 'rate_limited' | 'busy';

/** Pause between asks while another request holds a group. */
const BUSY_WAIT_MS = 4_000;
/** After this many asks a held group is treated as a failed try (~3 minutes). */
const MAX_BUSY_WAITS = 45;

export type SchedulerInput<T> = {
  items: T[];
  concurrency: number;
  /** Total tries per item, including the first. */
  attempts: number;
  /**
   * Runs one item. Call `started()` once the request is producing output —
   * that is what releases the others after the warm start.
   */
  run: (item: T, started: () => void) => Promise<GroupOutcome>;
  /** Pause before re-running after a rate limit. Injectable for tests. */
  wait?: (ms: number) => Promise<void>;
  /** Polled between items; true stops new work from starting. */
  cancelled?: () => boolean;
};

export type SchedulerResult<T> = {
  /** Items that never reached 'done'. */
  failed: T[];
  /** Concurrency at the end — lower than requested if rate limits were hit. */
  finalConcurrency: number;
};

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runGroups<T>(input: SchedulerInput<T>): Promise<SchedulerResult<T>> {
  const wait = input.wait ?? defaultWait;
  const queue = input.items.map((item) => ({ item, tries: 0, delayMs: 0, busyWaits: 0 }));
  const failed: T[] = [];
  let limit = Math.max(1, input.concurrency);
  let active = 0;
  let warm = queue.length <= 1;

  return new Promise<SchedulerResult<T>>((resolve) => {
    const finish = () => resolve({ failed, finalConcurrency: limit });

    const pump = () => {
      if (input.cancelled?.()) {
        if (active === 0) {
          failed.push(...queue.map((q) => q.item));
          queue.length = 0;
          finish();
        }
        return;
      }
      if (queue.length === 0 && active === 0) {
        finish();
        return;
      }
      // Until the first request is under way, it runs alone.
      const allowed = warm ? limit : 1;
      while (active < allowed && queue.length > 0) {
        const next = queue.shift()!;
        active++;
        void launch(next);
      }
    };

    const launch = async (entry: { item: T; tries: number; delayMs: number; busyWaits: number }) => {
      entry.tries++;
      let outcome: GroupOutcome;
      try {
        // Only the group that was rate limited waits; the others carry on at
        // the reduced concurrency.
        if (entry.delayMs > 0) await wait(entry.delayMs);
        outcome = await input.run(entry.item, () => {
          if (!warm) {
            warm = true;
            pump();
          }
        });
      } catch {
        outcome = 'retry';
      }

      active--;
      // Whatever happened to the first request, don't hold the rest behind it.
      warm = true;

      if (outcome === 'busy') {
        entry.busyWaits++;
        if (entry.busyWaits <= MAX_BUSY_WAITS) {
          // Not a failed try: nothing was attempted.
          entry.tries--;
          entry.delayMs = BUSY_WAIT_MS;
        } else {
          outcome = 'retry';
          entry.busyWaits = 0;
          entry.delayMs = 0;
        }
      } else if (outcome !== 'rate_limited') {
        entry.delayMs = 0;
      }

      if (outcome === 'rate_limited') {
        limit = Math.max(1, Math.floor(limit / 2));
        entry.delayMs = Math.min(30_000, entry.delayMs === 0 ? 5_000 : entry.delayMs * 2);
      }

      if (outcome !== 'done') {
        if (entry.tries < input.attempts) queue.push(entry);
        else failed.push(entry.item);
      }
      pump();
    };

    pump();
  });
}
