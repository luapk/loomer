/** Unit checks for stage estimates and the countdown. */
import {
  expectedSeconds,
  remainingSeconds,
  nextCountdown,
  formatClock,
  formatRough,
  formatTaken,
  recordStage,
  learnedRates,
  stageUnits,
  DEFAULT_RATES,
} from '../src/lib/stage-timing.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

// ── Expected durations ──────────────────────────────────────────────────────
{
  const small = expectedSeconds('shots', { shots: 6, groups: 1, concurrency: 4 });
  const large = expectedSeconds('shots', { shots: 45, groups: 8, concurrency: 4 });
  check('more shots take longer', large > small, `${small} vs ${large}`);

  const serial = expectedSeconds('shots', { shots: 30, groups: 5, concurrency: 1 });
  const parallel = expectedSeconds('shots', { shots: 30, groups: 5, concurrency: 5 });
  check('parallel groups cut wall time', parallel < serial / 3, `${parallel} vs ${serial}`);
  check('one wave is one group long', parallel === DEFAULT_RATES.shots * 6);

  check('shot writing scales with waves', stageUnits('shots', { shots: 30, groups: 5, concurrency: 4 }) === 12);
  check('a tiny stage has a floor', expectedSeconds('parse', { shots: 1 }) >= 20);
  check('plan estimate works before the shot count is known', expectedSeconds('plan', { scriptChars: 2000 }) > 45);
  check('plan estimate is bounded for a huge script', expectedSeconds('plan', { scriptChars: 500000 }) <= 45 * DEFAULT_RATES.plan);
  check('refs divide by concurrency', stageUnits('refs', { entities: 9, concurrency: 3 }) === 3);
  check('frames divide by concurrency', stageUnits('frames', { shots: 30, concurrency: 3 }) === 10);
  check('learned rate overrides the default', expectedSeconds('frames', { shots: 30 }, { frames: 6 }) === 60);
}

// ── Remaining time ──────────────────────────────────────────────────────────
{
  check('starts at the expectation', remainingSeconds({ expected: 120, elapsedSeconds: 0, fraction: null }) === 120);
  check('counts down before any progress exists', remainingSeconds({ expected: 120, elapsedSeconds: 30, fraction: null }) === 90);
  check('never reaches zero while still running', remainingSeconds({ expected: 120, elapsedSeconds: 500, fraction: null }) > 0);
  check('zero when finished', remainingSeconds({ expected: 120, elapsedSeconds: 60, fraction: 1 }) === 0);

  // Half done in 100s → 100s to go, whatever the prior said.
  check('trusts the observed rate once well under way', remainingSeconds({ expected: 60, elapsedSeconds: 100, fraction: 0.5 }) === 100);

  // 10% done in 30s: observed says 270, prior says 90. Blend sits between.
  const early = remainingSeconds({ expected: 120, elapsedSeconds: 30, fraction: 0.1 });
  check('blends prior and observation early on', early > 90 && early < 270, String(early));

  const a = remainingSeconds({ expected: 120, elapsedSeconds: 30, fraction: 0.1 });
  const b = remainingSeconds({ expected: 120, elapsedSeconds: 60, fraction: 0.25 });
  check('weight shifts toward observation as progress grows', Math.abs(b - 180) < Math.abs(a - 270));
  check('a negligible fraction is treated as no evidence', remainingSeconds({ expected: 100, elapsedSeconds: 10, fraction: 0.01 }) === 90);
}

// ── Countdown smoothing ─────────────────────────────────────────────────────
{
  check('first value is the estimate', nextCountdown(null, 160) === 160);
  check('ticks down by a second when on track', nextCountdown(160, 159) === 159);
  check('ignores small disagreements', nextCountdown(160, 165) === 159);
  check('never goes negative', nextCountdown(0, 0) === 0);

  const up = nextCountdown(100, 200);
  check('rises gently when the estimate grows', up > 99 && up < 130, String(up));
  const down = nextCountdown(200, 100);
  check('falls faster when the estimate shrinks', down < 160 && down > 100, String(down));
  check('good news moves further than bad news', 199 - down > up - 99);

  // Repeated ticks converge on a steady estimate that is itself counting down.
  let shown: number | null = 300;
  let estimate = 120;
  for (let i = 0; i < 20; i++) { shown = nextCountdown(shown, estimate); estimate -= 1; }
  check('converges on the estimate', Math.abs(shown! - estimate) <= 10, `${shown} vs ${estimate}`);

  // And once converged it is monotone: no upward flicker on a steady estimate.
  let monotone = true;
  let previous = shown!;
  for (let i = 0; i < 30; i++) {
    shown = nextCountdown(shown, estimate);
    estimate = Math.max(0, estimate - 1);
    if (shown > previous) monotone = false;
    previous = shown;
  }
  check('does not flicker upward on a steady estimate', monotone);
}

// ── Formatting ──────────────────────────────────────────────────────────────
{
  check('clock pads seconds', formatClock(125) === '2:05');
  check('clock under a minute', formatClock(35) === '0:35');
  check('clock past an hour', formatClock(3730) === '1:02:10');
  check('clock clamps negatives', formatClock(-5) === '0:00');
  check('rough seconds', formatRough(42) === '40 sec');
  check('rough whole minutes', formatRough(120) === '2 min');
  check('rough half minutes', formatRough(150) === '2½ min');
  check('rough has a floor', formatRough(1) === '5 sec');
  check('taken seconds', formatTaken(48) === '48s');
  check('taken minutes', formatTaken(185) === '3m 05s');
}

// ── Learning ────────────────────────────────────────────────────────────────
{
  let history = recordStage({}, 'frames', 100, { shots: 30, concurrency: 3 });
  check('records a per-unit rate', history.frames?.[0] === 10);
  check('learned rate is used', learnedRates(history).frames === 10);

  for (const s of [90, 110, 100, 1000, 95, 105]) {
    history = recordStage(history, 'frames', s, { shots: 30, concurrency: 3 });
  }
  check('keeps only recent runs', history.frames?.length === 5);
  const rate = learnedRates(history).frames!;
  check('median shrugs off one slow run', rate > 9 && rate < 12, String(rate));

  check('an implausibly fast stage is not recorded', recordStage({}, 'parse', 1, { shots: 10 }).parse === undefined);
  check('stages are learned independently', learnedRates(history).plan === undefined);
  check('empty history yields no rates', Object.keys(learnedRates({})).length === 0);
  check('garbage samples are ignored', learnedRates({ plan: [Number.NaN, -1] }).plan === undefined);
}

console.log(
  fail === 0
    ? `\x1b[32m  ✔ stage timing: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
