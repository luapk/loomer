'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Coffee, Clapperboard } from 'lucide-react';
import { FILM_FACTS } from '@/src/lib/film-facts';

const FACT_INTERVAL_MS = 28000;
const FADE_MS = 400;

/** Fisher–Yates shuffle so a session walks the facts in random order without repeats. */
function shuffled<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

interface Props {
  /** e.g. "Script breakdown usually takes 3–5 minutes." */
  estimate: string;
}

/**
 * Shown during the long script→breakdown waits: expectation-setting line,
 * a coffee-break nudge, and a rotating film fact so the wait gives back.
 */
export function WaitCard({ estimate }: Props) {
  const order = useMemo(() => shuffled(FILM_FACTS), []);
  const [index, setIndex] = useState(0);
  const [visible, setVisible] = useState(true);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    timerRef.current = setInterval(() => {
      setVisible(false);
      setTimeout(() => {
        setIndex((i) => (i + 1) % order.length);
        setVisible(true);
      }, FADE_MS);
    }, FACT_INTERVAL_MS);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [order.length]);

  return (
    <div className="rounded-panel bg-stone-950 text-white px-6 py-5 space-y-4 animate-rise [animation-delay:120ms]">
      <div className="flex items-center gap-3">
        <Coffee className="h-5 w-5 flex-shrink-0 text-white/70" strokeWidth={2.2} />
        <p className="text-sm font-bold">{estimate} <span className="font-medium text-white/60">We&rsquo;ll keep going while you&rsquo;re away.</span></p>
      </div>

      <div className="flex items-start gap-3 border-t border-white/10 pt-4">
        <Clapperboard className="h-5 w-5 text-white/70 flex-shrink-0" strokeWidth={2.2} />
        <p
          className="accent-serif text-xl leading-snug text-white/90 transition-opacity duration-300 min-h-[3.5rem]"
          style={{ opacity: visible ? 1 : 0 }}
        >
          {order[index]}
        </p>
      </div>
    </div>
  );
}
