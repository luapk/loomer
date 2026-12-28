'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Check } from 'lucide-react';
import { PACKS } from '@/src/lib/packs';
import { TopUpPacks, waitForCredits, balanceBeforePurchase } from '../TopUp';

/**
 * Credit purchase and auto-reload.
 *
 * Buying redirects to Stripe's hosted Checkout, so no card details ever reach
 * this app. Credits are granted when Stripe confirms payment, not on return,
 * so closing the tab mid-payment still credits the account.
 */
export function BuyCredits({ configured, balance, perImage }: {
  configured: boolean;
  /** The balance the page was drawn with, to tell when a purchase has landed. */
  balance: number;
  /** Credits a picture costs on the cheapest model, for "about N boards". */
  perImage: number;
}) {
  const packs = PACKS;
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [autoPack, setAutoPack] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(25);
  const [autoFailed, setAutoFailed] = useState(false);
  const [savingAuto, setSavingAuto] = useState(false);

  useEffect(() => {
    // Stripe sends the buyer back here before its webhook has credited them,
    // so the balance is asked for again until it rises, then the page redrawn.
    const params = new URLSearchParams(window.location.search);
    if (params.get('purchase') === 'success') {
      const before = balanceBeforePurchase();
      const ask = async () => {
        const res = await fetch('/api/credits', { cache: 'no-store' }).catch(() => null);
        const data = res?.ok ? await res.json() as { balance?: number } : null;
        return typeof data?.balance === 'number' ? data.balance : null;
      };
      if (before === null || balance > before) {
        // Already here, or nothing to compare against: say so and move on.
        setNotice(before === null ? 'Payment received. Your credits land in a few seconds.' : 'Credits added. You’re good to go.');
      } else {
        setNotice('Payment received. Adding your credits.');
        void waitForCredits(ask, before).then((landed) => {
          setNotice(landed
            ? 'Credits added. You’re good to go.'
            : 'Payment received. Your credits are taking longer than usual. Refresh in a minute.');
          if (landed) router.refresh();
        });
      }
    } else if (params.get('purchase') === 'cancelled') {
      setNotice('Checkout cancelled. Nothing was charged.');
    }
    if (params.has('purchase')) {
      window.history.replaceState(null, '', '/billing');
    }

    fetch('/api/billing/auto-reload')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { pack: string | null; threshold: number; failedAt: string | null } | null) => {
        if (!data) return;
        setAutoPack(data.pack);
        setThreshold(data.threshold);
        setAutoFailed(Boolean(data.failedAt));
      })
      .catch(() => { /* settings just stay at defaults */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  async function saveAutoReload(pack: string | null, newThreshold = threshold) {
    setSavingAuto(true);
    setError(null);
    try {
      const res = await fetch('/api/billing/auto-reload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pack, threshold: newThreshold }),
      });
      if (res.ok) {
        setAutoPack(pack);
        setAutoFailed(false);
      } else {
        const data = await res.json().catch(() => ({})) as { error?: string };
        setError(data.error ?? 'Couldn’t save that. Try again.');
      }
    } catch {
      setError('Lost the connection. Try again.');
    }
    setSavingAuto(false);
  }

  return (
    <div className="space-y-3">
      {notice && (
        <div className="rounded-2xl bg-emerald-50 px-4 py-3 flex items-start gap-2 animate-rise" data-testid="purchase-notice" role="status">
          <Check className="h-4 w-4 text-emerald-700 flex-shrink-0 mt-0.5" strokeWidth={3} />
          <p className="text-sm font-semibold text-stone-800">{notice}</p>
        </div>
      )}

      <TopUpPacks canBuy={configured} returnTo="/billing" balance={balance} perImage={perImage} />

      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}

      {/* Auto top-up */}
      <div className="glass rounded-3xl p-5 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-stone-950">Automatic top-up</p>
            <p className="text-xs text-stone-500 mt-0.5">
              {autoPack
                ? `Buys the ${packs.find((p) => p.id === autoPack)?.label ?? autoPack} pack when your balance drops below ${threshold} credits, or when a render needs more than you have.`
                : 'Off. Rendering pauses when you run out.'}
            </p>
          </div>
          {savingAuto && <Loader2 className="h-4 w-4 animate-spin text-stone-400 flex-shrink-0" />}
        </div>

        {autoFailed && (
          <p className="text-xs text-amber-700">
            The last automatic charge was declined. Check your card, then switch it back on below.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={autoPack ?? ''}
            onChange={(e) => { void saveAutoReload(e.target.value || null); }}
            disabled={!configured || savingAuto}
            className="rounded-full border border-stone-200 bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50"
          >
            <option value="">Off</option>
            {packs.map((pack) => (
              <option key={pack.id} value={pack.id}>
                Top up with {pack.label}
              </option>
            ))}
          </select>

          {autoPack && (
            <label className="text-xs text-stone-500 flex items-center gap-2">
              when below
              <input
                type="number"
                min={1}
                value={threshold}
                onChange={(e) => setThreshold(Number(e.target.value))}
                onBlur={() => { void saveAutoReload(autoPack, threshold); }}
                className="w-20 rounded-full border border-stone-200 px-3 py-1 text-xs font-semibold tabular-nums"
              />
              credits
            </label>
          )}
        </div>

        <p className="text-xs font-medium text-stone-500">
          Needs a saved card. Tick the box above when you buy, and top-ups happen
          quietly without stopping a render. One charge at a time, never more.
        </p>
      </div>
    </div>
  );
}
