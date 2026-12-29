'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { PACKS, bonusCredits, suggestedPack } from '@/src/lib/packs';
import { boardsFrom } from '@/src/lib/board-cost';

export type Credits = {
  /** Null until the first answer arrives. */
  balance: number | null;
  /** Admins are not charged. */
  exempt: boolean;
  /** Card payment is set up on this deployment. */
  canBuy: boolean;
  /** Asks again and returns the new balance. */
  refresh: () => Promise<number | null>;
};

/** The signed-in account's balance, kept current by whoever calls `refresh`. */
export function useCredits(): Credits {
  const [balance, setBalance] = useState<number | null>(null);
  const [exempt, setExempt] = useState(false);
  const [canBuy, setCanBuy] = useState(false);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/credits', { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json() as { balance?: number; exempt?: boolean; canBuy?: boolean };
      if (!live.current || typeof data.balance !== 'number') return null;
      setBalance(data.balance);
      setExempt(Boolean(data.exempt));
      setCanBuy(Boolean(data.canBuy));
      return data.balance;
    } catch {
      return null; // the screen still works without a balance
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void refresh();
    return () => { live.current = false; };
  }, [refresh]);

  return { balance, exempt, canBuy, refresh };
}

/**
 * The balance right now, for a decision that can't wait for the next render.
 * Null when it can't be read: the caller carries on and lets the server refuse.
 */
export async function readCredits(): Promise<{ balance: number; exempt: boolean; autoTopUp: boolean } | null> {
  try {
    const res = await fetch('/api/credits', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json() as { balance?: number; exempt?: boolean; autoTopUp?: boolean };
    return typeof data.balance === 'number'
      ? { balance: data.balance, exempt: Boolean(data.exempt), autoTopUp: Boolean(data.autoTopUp) }
      : null;
  } catch {
    return null;
  }
}

const BEFORE_KEY = 'loomer:balance-before-purchase';

/** Notes the balance on the way out to checkout, to tell on return when the purchase has landed. */
function rememberBalance(balance: number | null | undefined): void {
  try {
    if (typeof balance === 'number') window.sessionStorage.setItem(BEFORE_KEY, String(balance));
    else window.sessionStorage.removeItem(BEFORE_KEY);
  } catch { /* private browsing: the return just can't confirm the amount */ }
}

/** The balance noted before checkout, once. Null when there is none. */
export function balanceBeforePurchase(): number | null {
  try {
    const stored = window.sessionStorage.getItem(BEFORE_KEY);
    window.sessionStorage.removeItem(BEFORE_KEY);
    if (stored === null) return null;
    const value = Number(stored);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Waits for a purchase to land. Stripe sends the buyer back before its webhook
 * has credited them, so the balance is asked for again until it rises.
 */
export async function waitForCredits(
  refresh: () => Promise<number | null>,
  from: number,
  tries = 12,
): Promise<boolean> {
  for (let attempt = 0; attempt < tries; attempt++) {
    // The webhook has often landed already, so the first look is immediate.
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2500));
    const now = await refresh();
    if (now !== null && now > from) return true;
  }
  return false;
}

/**
 * The packs, as buttons that go straight to checkout.
 *
 * Used on the billing page and, in its compact form, inside a board when a
 * render needs more credits than the account has. `need` is that shortfall:
 * the smallest pack that covers it is the one picked out.
 */
export function TopUpPacks({
  canBuy,
  returnTo,
  balance,
  need = 0,
  perImage = 1,
  compact = false,
}: {
  canBuy: boolean;
  /** Path to come back to after paying. */
  returnTo: string;
  /** The balance now, noted so the return can tell when the purchase lands. */
  balance?: number | null;
  need?: number;
  /** Credits a picture costs on the model in use, for "about N boards". */
  perImage?: number;
  compact?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveCard, setSaveCard] = useState(true);
  const pick = suggestedPack(need);

  async function buy(packId: string) {
    setBusy(packId);
    setError(null);
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pack: packId, saveCard, returnTo }),
      });
      const data = await res.json().catch(() => ({})) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setError(data.error ?? 'Couldn’t open checkout. Try again.');
        setBusy(null);
        return;
      }
      rememberBalance(balance);
      window.location.href = data.url;
    } catch {
      setError('Lost the connection. Try again.');
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3" data-testid="top-up-packs">
      {!canBuy && (
        <p className="rounded-card bg-amber-100/80 px-4 py-3 text-sm font-medium text-amber-950" data-testid="top-up-off">
          Card payments aren&rsquo;t switched on yet. Ask Paul for credits in the meantime.
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {PACKS.map((pack) => {
          const picked = pack.id === pick.id;
          const bonus = bonusCredits(pack);
          const boards = boardsFrom(pack.credits, perImage);
          return (
            <button
              key={pack.id}
              type="button"
              onClick={() => { void buy(pack.id); }}
              disabled={!canBuy || busy !== null}
              data-testid={`pack-${pack.id}`}
              data-picked={picked}
              className={`group relative rounded-panel bg-white text-left transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-50 enabled:hover:-translate-y-0.5 enabled:active:translate-y-0 ${compact ? 'p-4' : 'p-5'} ${
                picked
                  ? 'shadow-[inset_0_0_0_2px_#0b0b0c,0_18px_40px_-28px_rgba(11,11,12,0.5)]'
                  : 'shadow-[inset_0_0_0_1px_rgba(11,11,12,0.1)] enabled:hover:shadow-[inset_0_0_0_1px_rgba(11,11,12,0.3)]'
              }`}
            >
              <span className="flex h-5 items-center justify-between gap-2">
                <span className="eyebrow">{pack.name}</span>
                {picked && (
                  <span className="disc h-5 bg-stone-950 px-2 text-[10px] font-bold uppercase tracking-wide text-white">
                    {need > 0 ? (pack.credits >= need ? 'Covers this' : 'Closest') : 'Suggested'}
                  </span>
                )}
              </span>
              <span className={`mt-2 flex items-baseline gap-2 font-extrabold tracking-tight text-stone-950 ${compact ? 'text-2xl' : 'text-3xl'}`}>
                {pack.label}
                {busy === pack.id && <Loader2 className="h-4 w-4 animate-spin" />}
              </span>
              <span className="num mt-1 block text-sm font-bold text-stone-950">{pack.credits} credits</span>
              <span className="mt-1 block text-xs font-medium text-stone-500">
                {boards >= 1 ? `About ${boards} ${boards === 1 ? 'board' : 'boards'}` : 'Part of a board'}
                {bonus > 0 && <span className="font-bold text-emerald-700"> · {bonus} credits free</span>}
              </span>
            </button>
          );
        })}
      </div>

      {canBuy && (
        <label className="flex items-center gap-2 text-xs font-medium text-stone-500">
          <input
            type="checkbox"
            checked={saveCard}
            onChange={(e) => setSaveCard(e.target.checked)}
            className="rounded border-stone-300"
          />
          Save my card so I can turn on automatic top-ups
        </label>
      )}

      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
    </div>
  );
}
