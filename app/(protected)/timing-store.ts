'use client';

import { useEffect, useRef, useState } from 'react';
import {
  learnedRates,
  nextCountdown,
  recordStage,
  type StageKey,
  type StageSize,
  type TimingHistory,
} from '@/src/lib/stage-timing';

/**
 * This browser's record of how long each stage has actually taken.
 *
 * Kept in localStorage rather than on the server because it describes this
 * connection and this account's rate limits as much as it describes the app,
 * and because an estimate isn't worth a database write.
 */
const KEY = 'loomer-stage-timings-v1';

function read(): TimingHistory {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as TimingHistory) : {};
  } catch {
    return {};
  }
}

/** Per-unit rates learned from earlier runs, or an empty object. */
export function loadLearnedRates(): Partial<Record<StageKey, number>> {
  if (typeof window === 'undefined') return {};
  return learnedRates(read());
}

/** Records a finished stage so the next estimate for it is better. */
export function rememberStage(stage: StageKey, seconds: number, size: StageSize): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(recordStage(read(), stage, seconds, size)));
  } catch {
    // Private mode or a full quota: estimates fall back to the defaults.
  }
}

/** Re-renders once a second and returns the current time. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * A countdown that ticks every second and eases toward the latest estimate
 * instead of jumping to it. `resetKey` restarts it — pass the stage name so a
 * new stage begins from its own estimate rather than the last stage's tail.
 */
export function useCountdown(estimate: number | null, resetKey: string): number | null {
  const [shown, setShown] = useState<number | null>(estimate);
  const latest = useRef(estimate);
  latest.current = estimate;

  useEffect(() => {
    setShown(latest.current);
    const timer = setInterval(() => {
      setShown((prev) => (latest.current === null ? null : nextCountdown(prev, latest.current)));
    }, 1000);
    return () => clearInterval(timer);
  }, [resetKey]);

  return shown;
}
