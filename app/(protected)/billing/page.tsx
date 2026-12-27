import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getSession } from '@/src/lib/auth';
import { getDb } from '@/src/lib/db';
import { ensureStarterCredits, getBalance, PARSE_CREDIT_COST } from '@/src/lib/credits';
import { listedImageModels } from '@/src/lib/image-model-list';
import { offeredModels } from '@/src/lib/image-models';
import { Badge } from '@/src/components/ui/badge';
import { AdminGrantPanel } from './AdminGrantPanel';
import { BuyCredits } from './BuyCredits';
import { PACKS, isConfigured as stripeConfigured } from '@/src/lib/stripe';

export const dynamic = 'force-dynamic';

function reasonLabel(reason: string): string {
  switch (reason) {
    case 'signup_bonus': return 'Welcome credits';
    case 'purchase': return 'Purchase';
    case 'grant': return 'Added by admin';
    case 'refund': return 'Refund';
    case 'debit': return 'Rendering';
    default: return reason;
  }
}

export default async function BillingPage() {
  const session = await getSession();
  if (!session) redirect('/login');

  const db = getDb();
  const isAdmin = session.role === 'ADMIN';
  // Priced against what Google offers today, not a list that may have moved on.
  const imageModels = offeredModels(await listedImageModels(), { admin: isAdmin });
  if (!isAdmin) await ensureStarterCredits(db, session.uid);

  const [balance, entries] = await Promise.all([
    getBalance(db, session.uid),
    db.creditLedger.findMany({
      where: { user_id: session.uid },
      orderBy: { created_at: 'desc' },
      take: 30,
      select: { id: true, delta: true, reason: true, note: true, created_at: true },
    }),
  ]);

  return (
    <div className="max-w-3xl mx-auto px-6 py-12 space-y-8">
      <div>
        <h1 className="display text-4xl sm:text-5xl text-stone-950 animate-rise">Billing</h1>
        <p className="mt-1 text-stone-500 text-sm">Credits pay for stills, frames and script reads.</p>
      </div>

      {/* Balance */}
      <div className="glass rounded-3xl p-6">
        {isAdmin ? (
          <>
            <p className="eyebrow">Balance</p>
            <p className="slate text-6xl text-stone-950 mt-3">Unlimited</p>
            <p className="text-sm text-stone-500 mt-2">
              You&rsquo;re an admin, so nothing is charged. Your usage still shows below.
            </p>
          </>
        ) : (
          <>
            <p className="eyebrow">Balance</p>
            <p className="slate text-7xl text-stone-950 mt-3">
              {balance} <span className="text-base font-bold tracking-normal text-stone-400">credits</span>
            </p>
            {balance <= 20 && (
              <p className="text-sm text-amber-700 mt-2">
                Running low. That&rsquo;s about {Math.max(0, Math.floor(balance / 42))} more boards.
              </p>
            )}
          </>
        )}
      </div>

      {/* Packs */}
      <div className="space-y-3">
        <h2 className="text-xl font-extrabold tracking-tight text-stone-950">Top up</h2>
        <BuyCredits
          configured={stripeConfigured()}
          packs={PACKS.map((p) => ({
            id: p.id,
            label: p.label,
            credits: p.credits,
            note: p.note,
            highlight: p.id === 'medium',
          }))}
        />
      </div>

      {/* What things cost */}
      <div className="space-y-3">
        <h2 className="text-xl font-extrabold tracking-tight text-stone-950">What things cost</h2>
        <div className="glass rounded-3xl divide-y divide-black/[0.06]">
          {imageModels.map(({ id: model, label, description, credits: cost }) => (
            <div key={model} className="flex items-center justify-between px-5 py-3">
              <span className="text-sm font-semibold text-stone-800">{label} · {description}</span>
              <span className="num text-sm font-bold text-stone-950">
                {cost} {cost === 1 ? 'credit' : 'credits'} / image
              </span>
            </div>
          ))}
          <div className="flex items-center justify-between px-5 py-3">
            <span className="text-sm font-semibold text-stone-800">Reading a script</span>
            <span className="num text-sm font-bold text-stone-950">{PARSE_CREDIT_COST} credits</span>
          </div>
        </div>
        <p className="text-xs font-medium text-stone-500">
          A typical 24-shot board uses about 42 credits on Flash, stills included.
          Anything that fails to render is refunded.
        </p>
      </div>

      {/* History */}
      <div className="space-y-3">
        <h2 className="text-xl font-extrabold tracking-tight text-stone-950">History</h2>
        {entries.length === 0 ? (
          <div className="glass rounded-3xl p-8 text-center">
            <p className="text-sm font-medium text-stone-500">Nothing yet.</p>
          </div>
        ) : (
          <div className="glass rounded-3xl divide-y divide-black/[0.06]">
            {entries.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-stone-800">{reasonLabel(entry.reason)}</p>
                  {entry.note && entry.note !== reasonLabel(entry.reason) && <p className="text-xs font-medium text-stone-500 truncate">{entry.note}</p>}
                </div>
                <div className="flex items-center gap-3 flex-shrink-0">
                  <span className="text-xs font-medium text-stone-500">
                    {entry.created_at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                  </span>
                  <span
                    className={`disc h-7 min-w-[2.75rem] px-2.5 text-xs ${entry.delta > 0 ? 'disc-done' : 'disc-soft'}`}
                  >
                    {entry.delta > 0 ? '+' : ''}{entry.delta}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {isAdmin && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-extrabold tracking-tight text-stone-950">Accounts</h2>
            <Badge variant="outline">Admin</Badge>
          </div>
          <AdminGrantPanel />
        </div>
      )}

      <div className="pt-2">
        <Link href="/list" className="text-xs font-medium text-stone-500 hover:text-stone-700 transition-colors">
          ← Back to projects
        </Link>
      </div>
    </div>
  );
}
