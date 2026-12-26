'use client';

import { useEffect, useMemo, useRef } from 'react';
import { Loader2, Check } from 'lucide-react';
import { analyseWriting } from '@/src/lib/generation-progress';
import {
  expectedSeconds,
  formatClock,
  formatRough,
  formatTaken,
  remainingSeconds,
  type StageKey,
  type StageSize,
} from '@/src/lib/stage-timing';
import { loadLearnedRates, rememberStage, useCountdown, useNow } from './timing-store';

/**
 * Progress for script analysis: the plan, the shot blocks, the shot breakdown.
 *
 * All three steps are on screen from the start, each with how long it is
 * expected to take, so the wait has a shape before it begins. The running step
 * shows a countdown; finished steps show what they actually took.
 *
 * Progress itself is still read from real signal — section headings and shot
 * blocks in the streaming markdown, the parser's job count. The countdown is
 * an estimate and is marked as one (≈). It starts from the size of the job
 * and this browser's earlier runs, and shifts to the observed rate as work
 * lands.
 */

export type ParseStats = { shots: number; jobs: number; done: number } | null;

/** Set while the shot blocks are being written by parallel requests. */
export type FanOut = { groups: number; groupsDone: number; concurrency: number };

type Step = 'plan' | 'shots' | 'parse';
const STEP_ORDER: Step[] = ['plan', 'shots', 'parse'];
const STEP_LABEL: Record<Step, string> = {
  plan: 'Cast and plan',
  shots: 'Writing the shots',
  parse: 'Putting it together',
};

/**
 * A clock whose digits tick over one at a time: only a digit that changed is
 * re-mounted, so the seconds move and the minutes sit still.
 */
function Clock({ value }: { value: string }) {
  return (
    <span className="num inline-flex" aria-hidden>
      {value.split('').map((ch, i) => (
        <span key={`${i}-${ch}`} className={/\d/.test(ch) ? 'inline-block animate-tick' : 'inline-block'}>
          {ch}
        </span>
      ))}
    </span>
  );
}

export function GenerationProgress({
  stage,
  markdown,
  parseStats,
  startedAt,
  scriptChars,
  fanOut,
}: {
  stage: 'writing' | 'parsing';
  /** Markdown accumulated so far — the writing stage's progress signal. */
  markdown: string;
  /** Real job counts from the parser, once it has planned the work. */
  parseStats: ParseStats;
  /** When the current stage (writing or parsing) began. */
  startedAt: number;
  scriptChars?: number;
  fanOut?: FanOut | null;
}) {
  const now = useNow();
  const rates = useMemo(() => loadLearnedRates(), []);
  const writing = analyseWriting(markdown);

  // Which step is running. The plan is over once shot blocks are being
  // written — by this stream, or by the fan-out that follows a plan.
  const planOver = !!fanOut || writing.phase === 'shots' || writing.phase === 'audit';
  const step: Step = stage === 'parsing' ? 'parse' : planOver ? 'shots' : 'plan';

  // When each step began, as observed here. One instance of this component
  // spans the whole analysis, so these survive the stage changes.
  const begun = useRef<Partial<Record<Step, number>>>({});
  const taken = useRef<Partial<Record<Step, number>>>({});
  if (begun.current[step] === undefined) {
    begun.current[step] = step === 'shots' ? Date.now() : startedAt;
  }

  const size: StageSize = {
    scriptChars,
    shots: writing.totalShots ?? parseStats?.shots ?? undefined,
    groups: fanOut?.groups,
    // A board written in one stream is one group, one at a time.
    concurrency: fanOut ? fanOut.concurrency : 1,
  };
  if (!fanOut && size.shots) size.groups = 1;
  const sizeRef = useRef(size);
  sizeRef.current = size;

  // Close out the previous step when the next one starts, and remember how
  // long it took for next time.
  const index = STEP_ORDER.indexOf(step);
  useEffect(() => {
    const previous = STEP_ORDER[index - 1];
    if (!previous) return;
    const start = begun.current[previous];
    const end = begun.current[step];
    if (start === undefined || end === undefined || taken.current[previous] !== undefined) return;
    const seconds = Math.max(0, (end - start) / 1000);
    taken.current[previous] = seconds;
    rememberStage(previous as StageKey, seconds, sizeRef.current);
  }, [index, step]);

  // The breakdown finishes by unmounting this component.
  const parseComplete = !!parseStats && parseStats.jobs > 0 && parseStats.done >= parseStats.jobs;
  const parseCompleteRef = useRef(parseComplete);
  parseCompleteRef.current = parseComplete;
  useEffect(() => () => {
    const start = begun.current.parse;
    if (start !== undefined && parseCompleteRef.current) {
      rememberStage('parse', (Date.now() - start) / 1000, sizeRef.current);
    }
  }, []);

  const stepStart = begun.current[step] ?? startedAt;
  const elapsedSeconds = Math.max(0, (now - stepStart) / 1000);
  const firstStart = begun.current.plan ?? begun.current.shots ?? begun.current.parse ?? startedAt;
  const totalElapsed = Math.max(0, (now - firstStart) / 1000);

  const fraction =
    step === 'parse'
      ? parseStats && parseStats.jobs > 0 ? parseStats.done / parseStats.jobs : null
      : step === 'shots'
        ? writing.fraction
        // The plan has no denominator: the bible's size isn't known until
        // it is written.
        : null;

  const expected: Record<Step, number> = {
    plan: expectedSeconds('plan', size, rates),
    shots: expectedSeconds('shots', size, rates),
    parse: expectedSeconds('parse', size, rates),
  };

  const estimate = remainingSeconds({ expected: expected[step], elapsedSeconds, fraction });
  const countdown = useCountdown(estimate, step);
  const later = STEP_ORDER.slice(index + 1).reduce((sum, s) => sum + expected[s], 0);
  const overall = (countdown ?? estimate) + later;

  const label =
    step === 'parse'
      ? parseComplete ? 'Nearly there' : parseStats ? 'Putting the board together' : 'Reading it back'
      : step === 'shots' && fanOut && writing.totalShots
        ? 'Writing the shots'
        : writing.label;

  const detail =
    step === 'shots' && fanOut && writing.totalShots
      ? `${Math.min(writing.shotsWritten, writing.totalShots)} of ${writing.totalShots} under way`
      : step === 'parse' && parseStats
        ? `${parseStats.shots} shot${parseStats.shots === 1 ? '' : 's'}`
        : writing.characters + writing.locations + writing.props > 0
          ? `${writing.characters} character${writing.characters === 1 ? '' : 's'} · ${writing.locations} location${writing.locations === 1 ? '' : 's'} · ${writing.props} prop${writing.props === 1 ? '' : 's'}` +
            (writing.totalShots !== null ? ` · ${writing.totalShots} shots planned` : '')
          : null;

  const left = countdown ?? estimate;

  return (
    <div className="glass rounded-3xl p-6 sm:p-7 space-y-6 animate-rise" data-testid="generation-progress">
      {/* What is happening, and the countdown for it */}
      <div className="flex items-end justify-between gap-6">
        <div className="min-w-0 space-y-1">
          <p className="eyebrow">Step {index + 1} of {STEP_ORDER.length}</p>
          <p key={label} className="text-2xl font-extrabold tracking-tight text-stone-950 truncate animate-rise">{label}</p>
          {detail && <p className="num text-[13px] font-semibold text-stone-500">{detail}</p>}
        </div>
        <div className="text-right flex-shrink-0">
          <p
            className="slate text-6xl sm:text-7xl text-stone-950"
            data-testid="step-countdown"
            aria-label={`About ${formatRough(left)} left in this step`}
          >
            <Clock value={left <= 0 ? '0:00' : formatClock(left)} />
          </p>
          <p className="text-xs font-bold text-stone-400 mt-2">left, roughly</p>
        </div>
      </div>

      {/* The bar. Indeterminate until a real denominator exists. */}
      <div className="h-2 rounded-full bg-stone-900/[0.07] overflow-hidden">
        {fraction === null ? (
          <div className="h-full w-1/3 rounded-full bg-stone-950 animate-indeterminate" />
        ) : (
          <div
            className="sheen h-full rounded-full bg-stone-950 transition-[width] duration-700 ease-out"
            style={{ width: `${Math.max(2, fraction * 100)}%` }}
          />
        )}
      </div>

      {/* Every step, with its time: taken, counting down, or expected. */}
      <ol className="grid grid-cols-3 gap-4" data-testid="pipeline-steps">
        {STEP_ORDER.map((s, i) => {
          const state = i < index ? 'done' : i === index ? 'active' : 'todo';
          // A step that never ran here (a re-parse opens straight on the
          // breakdown) has no time to show.
          const skipped = state === 'done' && taken.current[s] === undefined && begun.current[s] === undefined;
          const time =
            state === 'done'
              ? skipped ? 'Done' : formatTaken(taken.current[s] ?? ((begun.current[STEP_ORDER[i + 1]!] ?? now) - (begun.current[s] ?? now)) / 1000)
              : state === 'active'
                ? `${formatClock(left)} left`
                : `about ${formatRough(expected[s])}`;
          return (
            <li
              key={s}
              className={`flex items-start gap-3 transition-opacity duration-500 ${state === 'todo' ? 'opacity-35' : ''}`}
              data-step={s}
              data-state={state}
            >
              <span className={`slate text-4xl w-6 flex-shrink-0 ${state === 'done' ? 'text-stone-300' : 'text-stone-950'}`}>
                {i + 1}
              </span>
              <span className="min-w-0 pt-0.5">
                <span className="flex items-center gap-1.5 text-[13px] font-extrabold tracking-tight text-stone-950 leading-tight">
                  {STEP_LABEL[s]}
                  {state === 'done' && <Check className="h-3.5 w-3.5 text-emerald-600 flex-shrink-0 animate-pop" strokeWidth={3.5} />}
                  {state === 'active' && <Loader2 className="h-3 w-3 animate-spin text-stone-500 flex-shrink-0" />}
                </span>
                <span className="num block text-xs font-semibold text-stone-500 mt-0.5">{time}</span>
              </span>
            </li>
          );
        })}
      </ol>

      <div className="flex items-center justify-between gap-4 border-t border-black/[0.06] pt-4 text-xs font-semibold text-stone-500">
        <span className="num">{formatTaken(totalElapsed)} so far</span>
        <span className="num text-stone-950" data-testid="overall-countdown">
          Ready in about {formatClock(overall)}
        </span>
      </div>

      <p className="text-xs text-stone-500">
        Times are a best guess and sharpen as we go. If this tab closes, your
        work is saved and picks up where it stopped.
      </p>
    </div>
  );
}

/**
 * A one-line countdown for the image stages, where the unit is a still or a
 * frame and the count is already on screen.
 */
export function StageCountdown({
  stage,
  done,
  total,
  startedAt,
  concurrency = 3,
}: {
  stage: 'refs' | 'frames';
  done: number;
  total: number;
  startedAt: number;
  concurrency?: number;
}) {
  const now = useNow();
  const rates = useMemo(() => loadLearnedRates(), []);
  const size: StageSize =
    stage === 'refs' ? { entities: total, concurrency } : { shots: total, concurrency };
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const finished = useRef(false);
  finished.current = total > 0 && done >= total;

  // Record the stage when it ends — but only if it ran to completion, so a
  // cancelled run doesn't teach the estimator that stills take four seconds.
  useEffect(() => () => {
    if (finished.current) rememberStage(stage, (Date.now() - startedAt) / 1000, sizeRef.current);
  }, [stage, startedAt]);

  const elapsedSeconds = Math.max(0, (now - startedAt) / 1000);
  const fraction = total > 0 ? done / total : null;
  const estimate = remainingSeconds({
    expected: expectedSeconds(stage, size, rates),
    elapsedSeconds,
    fraction,
  });
  const countdown = useCountdown(estimate, `${stage}-${startedAt}`);

  return (
    <span className="num font-semibold text-stone-500" data-testid={`${stage}-countdown`}>
      {done} of {total} · about {formatClock(countdown ?? estimate)} left
    </span>
  );
}
