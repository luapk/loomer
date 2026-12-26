/**
 * How long each step of a board takes, and the countdown shown for it.
 *
 * The old readout said "about 2.5 min left" once a rate could be measured and
 * nothing at all before that, which for the first minute of a ten-minute wait
 * meant no number. And it covered one stage at a time, so there was no way to
 * see that writing would be followed by another wait for the shot breakdown.
 *
 * Here every stage has an expected duration before it starts, a countdown
 * while it runs, and its actual time once done:
 *
 *   before   an estimate from the size of the job — and, once this browser
 *            has run the stage before, from how long it really took here
 *   during   the estimate blended with the rate observed so far, weighted
 *            toward what is observed as evidence accumulates
 *   after    the measured time
 *
 * Estimates are labelled as estimates wherever they are shown. Nothing here
 * invents precision: the numbers are per-unit rates multiplied by counts.
 */

export type StageKey = 'plan' | 'shots' | 'parse' | 'refs' | 'frames';

export type StageSize = {
  /** Script length in characters, for the plan stage. */
  scriptChars?: number;
  /** Shots on the board. */
  shots?: number;
  /** Shot groups being written in pass 2. */
  groups?: number;
  /** Requests running at once. */
  concurrency?: number;
  /** Bible entities needing reference stills. */
  entities?: number;
};

/**
 * Seconds per unit of work, by stage. These are starting assumptions, used
 * only until this browser has measured the stage itself.
 */
export const DEFAULT_RATES: Record<StageKey, number> = {
  // Per planned shot. The plan is mostly the bible, which grows with the cast
  // rather than the shot count, hence the floor in expectedSeconds().
  plan: 4,
  // Per shot block, written serially within a group.
  shots: 22,
  // Per shot, across parallel extraction calls.
  parse: 2,
  // Per entity: two candidate stills.
  refs: 24,
  // Per frame.
  frames: 18,
};

/** How many units of work a stage has, given the board's size. */
export function stageUnits(stage: StageKey, size: StageSize): number {
  const shots = Math.max(1, size.shots ?? 12);
  switch (stage) {
    case 'plan':
      // Before the shot count is known, guess it from the script: roughly one
      // shot per 90 characters of script, within the board's limits.
      return size.shots ?? clamp(Math.round((size.scriptChars ?? 1200) / 90), 6, 45);
    case 'shots': {
      // Groups run in parallel, so wall time follows the largest group and
      // the number of waves, not the total.
      const groups = Math.max(1, size.groups ?? Math.ceil(shots / 6));
      const concurrency = Math.max(1, size.concurrency ?? 4);
      const perGroup = Math.ceil(shots / groups);
      const waves = Math.ceil(groups / concurrency);
      return perGroup * waves;
    }
    case 'parse':
      return shots;
    case 'refs':
      return Math.ceil(Math.max(1, size.entities ?? 6) / Math.max(1, size.concurrency ?? 3));
    case 'frames':
      return Math.ceil(shots / Math.max(1, size.concurrency ?? 3));
  }
}

const FLOOR_SECONDS: Record<StageKey, number> = {
  plan: 45,
  shots: 25,
  parse: 20,
  refs: 20,
  frames: 15,
};

/** Expected seconds for a stage before it has produced any evidence. */
export function expectedSeconds(
  stage: StageKey,
  size: StageSize,
  rates: Partial<Record<StageKey, number>> = {},
): number {
  const rate = rates[stage] ?? DEFAULT_RATES[stage];
  return Math.max(FLOOR_SECONDS[stage], Math.round(rate * stageUnits(stage, size)));
}

/**
 * Seconds left in a running stage.
 *
 * Early on the observed rate is one or two data points and swings wildly, so
 * it gets little weight; by the time a third of the work is done it gets all
 * of it. Before any progress exists the answer is simply the expectation
 * minus the time already spent, which is what lets a countdown start at
 * second zero instead of appearing a minute in.
 */
export function remainingSeconds(input: {
  expected: number;
  elapsedSeconds: number;
  /** 0–1, or null while the stage has no measurable progress. */
  fraction: number | null;
}): number {
  const { expected, elapsedSeconds, fraction } = input;
  // Never promise less than a sliver while the stage is still running.
  const fromPrior = Math.max(expected * 0.05, expected - elapsedSeconds);

  if (fraction === null || fraction <= 0.02) return Math.round(fromPrior);
  if (fraction >= 1) return 0;

  const observed = (elapsedSeconds * (1 - fraction)) / fraction;
  const weight = Math.min(1, fraction / 0.3);
  return Math.max(0, Math.round((1 - weight) * fromPrior + weight * observed));
}

/**
 * One tick of the displayed countdown.
 *
 * A countdown that is recomputed from scratch every second jumps around: 2:40,
 * 3:05, 2:10. People read that as broken. So the displayed value counts down
 * by itself and is only *pulled toward* the latest estimate — quickly when the
 * estimate says less time, gently when it says more, and not at all for
 * differences too small to matter.
 */
export function nextCountdown(displayed: number | null, estimate: number, tickSeconds = 1): number {
  if (displayed === null) return estimate;
  const ticked = Math.max(0, displayed - tickSeconds);
  const gap = estimate - ticked;
  const tolerance = Math.max(4, ticked * 0.08);
  if (Math.abs(gap) <= tolerance) return ticked;
  // Good news lands faster than bad news.
  const pull = gap < 0 ? 0.5 : 0.2;
  return Math.max(0, Math.round(ticked + gap * pull));
}

/** "2:40", "0:35", or "1:02:10" past an hour. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

/** "45 sec", "2 min", "2½ min" — for a stage that hasn't started. */
export function formatRough(seconds: number): string {
  if (seconds < 55) return `${Math.max(5, Math.round(seconds / 5) * 5)} sec`;
  const half = Math.round(seconds / 30) / 2;
  const whole = Math.floor(half);
  return half % 1 === 0 ? `${whole} min` : `${whole}½ min`;
}

/** "48s", "3m 05s" — for a stage that has finished. */
export function formatTaken(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  return m === 0 ? `${s}s` : `${m}m ${String(s % 60).padStart(2, '0')}s`;
}

// ── Learning from this browser's own runs ──────────────────────────────────

export type TimingHistory = Partial<Record<StageKey, number[]>>;

const KEEP = 5;

/** Adds a finished stage's per-unit rate to the history. */
export function recordStage(
  history: TimingHistory,
  stage: StageKey,
  seconds: number,
  size: StageSize,
): TimingHistory {
  const units = stageUnits(stage, size);
  // A stage that finished implausibly fast was cancelled or cached; it says
  // nothing about how long the next one will take.
  if (units <= 0 || seconds < 3) return history;
  const rate = seconds / units;
  const prior = history[stage] ?? [];
  return { ...history, [stage]: [...prior, rate].slice(-KEEP) };
}

/**
 * Per-unit rates to use, by stage: the median of recent runs where there are
 * any. The median, not the mean, so one run that sat behind a rate limit
 * doesn't inflate every estimate after it.
 */
export function learnedRates(history: TimingHistory): Partial<Record<StageKey, number>> {
  const rates: Partial<Record<StageKey, number>> = {};
  for (const stage of Object.keys(history) as StageKey[]) {
    const samples = [...(history[stage] ?? [])].filter((n) => Number.isFinite(n) && n > 0);
    if (samples.length === 0) continue;
    samples.sort((a, b) => a - b);
    const mid = Math.floor(samples.length / 2);
    rates[stage] = samples.length % 2 === 1 ? samples[mid]! : (samples[mid - 1]! + samples[mid]!) / 2;
  }
  return rates;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
