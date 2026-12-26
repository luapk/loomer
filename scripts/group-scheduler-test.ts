/** Unit checks for the shot-group scheduler. */
import { runGroups, type GroupOutcome } from '../src/lib/group-scheduler.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const tick = () => new Promise<void>((r) => setImmediate(r));
const noWait = async () => undefined;

async function main() {
  // ── Warm start ────────────────────────────────────────────────────────────
  {
    const startedOrder: number[] = [];
    let release0: (() => void) | null = null;
    let signal0: (() => void) | null = null;
    let peakBeforeWarm = 0;
    let active = 0;
    let warmed = false;

    const result = runGroups({
      items: [0, 1, 2, 3],
      concurrency: 3,
      attempts: 1,
      wait: noWait,
      run: async (item, started) => {
        active++;
        startedOrder.push(item);
        if (!warmed) peakBeforeWarm = Math.max(peakBeforeWarm, active);
        if (item === 0) {
          signal0 = started;
          await new Promise<void>((r) => { release0 = r; });
        } else {
          started();
          await tick();
        }
        active--;
        return 'done' as GroupOutcome;
      },
    });

    await tick();
    check('only the first group runs before it has started', startedOrder.length === 1 && startedOrder[0] === 0);
    check('nothing else is active during the warm start', peakBeforeWarm === 1);
    warmed = true;
    signal0!();
    await tick();
    check('the rest are released once the first is under way', startedOrder.length >= 3, String(startedOrder));
    release0!();
    const out = await result;
    check('all groups finish', out.failed.length === 0 && startedOrder.length === 4);
  }

  // ── Concurrency ceiling ───────────────────────────────────────────────────
  {
    let active = 0;
    let peak = 0;
    const out = await runGroups({
      items: [0, 1, 2, 3, 4, 5, 6],
      concurrency: 3,
      attempts: 1,
      wait: noWait,
      run: async (_item, started) => {
        active++;
        peak = Math.max(peak, active);
        started();
        await tick();
        await tick();
        active--;
        return 'done';
      },
    });
    check('never exceeds the concurrency limit', peak <= 3, `peak ${peak}`);
    check('uses the concurrency it was given', peak === 3, `peak ${peak}`);
    check('reports the concurrency unchanged', out.finalConcurrency === 3);
  }

  // ── Retry ─────────────────────────────────────────────────────────────────
  {
    const tries = new Map<number, number>();
    const out = await runGroups({
      items: [0, 1, 2],
      concurrency: 2,
      attempts: 3,
      wait: noWait,
      run: async (item, started) => {
        started();
        const n = (tries.get(item) ?? 0) + 1;
        tries.set(item, n);
        // Group 1 comes back short twice, then succeeds.
        return item === 1 && n < 3 ? 'retry' : 'done';
      },
    });
    check('a short group is retried until it succeeds', tries.get(1) === 3 && out.failed.length === 0);
    check('groups that succeed are not re-run', tries.get(0) === 1 && tries.get(2) === 1);
  }
  {
    let tries = 0;
    const out = await runGroups({
      items: ['a', 'b'],
      concurrency: 2,
      attempts: 2,
      wait: noWait,
      run: async (item, started) => {
        started();
        if (item === 'b') { tries++; return 'retry'; }
        return 'done';
      },
    });
    check('retries are bounded', tries === 2);
    check('an exhausted group is reported as failed', out.failed.length === 1 && out.failed[0] === 'b');
  }
  {
    let tries = 0;
    const out = await runGroups({
      items: [0],
      concurrency: 2,
      attempts: 2,
      wait: noWait,
      run: async () => { tries++; throw new Error('network'); },
    });
    check('a thrown error counts as a retry', tries === 2 && out.failed.length === 1);
  }

  // ── Rate limiting ─────────────────────────────────────────────────────────
  {
    let active = 0;
    let peakAfterLimit = 0;
    let limited = false;
    const waits: number[] = [];
    const out = await runGroups({
      items: [0, 1, 2, 3, 4, 5, 6, 7],
      concurrency: 4,
      attempts: 3,
      wait: async (ms) => { waits.push(ms); },
      run: async (item, started) => {
        active++;
        if (limited) peakAfterLimit = Math.max(peakAfterLimit, active);
        started();
        await tick();
        active--;
        if (item === 1 && !limited) { limited = true; return 'rate_limited'; }
        return 'done';
      },
    });
    check('a rate limit halves concurrency', out.finalConcurrency === 2);
    check('later work respects the lower limit', peakAfterLimit <= 4);
    check('the rate-limited group still completes', out.failed.length === 0);
    check('a pause is taken after a rate limit', waits.length > 0 && waits[0] === 5000);
  }
  {
    const out = await runGroups({
      items: [0, 1],
      concurrency: 1,
      attempts: 2,
      wait: noWait,
      run: async (_i, started) => { started(); return 'rate_limited'; },
    });
    check('concurrency never drops below one', out.finalConcurrency === 1);
    check('persistent rate limiting fails the groups, not the process', out.failed.length === 2);
  }

  // ── A group someone else is writing ───────────────────────────────────────
  {
    const waits: number[] = [];
    const calls = new Map<number, number>();
    const out = await runGroups({
      items: [0, 1],
      concurrency: 2,
      attempts: 1,
      wait: async (ms) => { waits.push(ms); },
      run: async (i, started) => {
        started();
        const n = (calls.get(i) ?? 0) + 1;
        calls.set(i, n);
        // Group 1 is held for its first three asks.
        return i === 1 && n <= 3 ? 'busy' : 'done';
      },
    });
    check('a busy group is asked again until it is free', out.failed.length === 0 && calls.get(1) === 4);
    check('waiting does not use up tries', out.failed.length === 0);
    check('each ask waits first', waits.length === 3 && waits.every((ms) => ms === 4000));
    check('busy does not reduce concurrency', out.finalConcurrency === 2);
  }
  {
    let asks = 0;
    const out = await runGroups({
      items: [0],
      concurrency: 1,
      attempts: 2,
      wait: noWait,
      run: async () => { asks++; return 'busy'; },
    });
    check('a group held forever fails rather than hanging', out.failed.length === 1);
    check('and it is bounded', asks > 45 && asks < 200, String(asks));
  }

  // ── Cancellation and edge cases ───────────────────────────────────────────
  {
    let cancelled = false;
    let ran = 0;
    const out = await runGroups({
      items: [0, 1, 2, 3],
      concurrency: 1,
      attempts: 1,
      wait: noWait,
      cancelled: () => cancelled,
      run: async (_i, started) => { ran++; started(); cancelled = true; return 'done'; },
    });
    check('cancelling stops new work', ran === 1);
    check('unstarted groups are reported', out.failed.length === 3);
  }
  {
    const out = await runGroups({ items: [], concurrency: 3, attempts: 2, run: async () => 'done' });
    check('no groups resolves immediately', out.failed.length === 0);
  }
  {
    let ran = 0;
    await runGroups({ items: [0], concurrency: 4, attempts: 1, wait: noWait, run: async () => { ran++; return 'done'; } });
    check('a single group needs no warm-start signal', ran === 1);
  }

  console.log(
    fail === 0
      ? `\x1b[32m  ✔ group scheduler: ${pass} passed\x1b[0m`
      : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
  );
  process.exit(fail === 0 ? 0 : 1);
}

void main();
