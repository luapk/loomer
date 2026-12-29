import { redirect } from 'next/navigation';
import Link from 'next/link';
import { getSession } from '@/src/lib/auth';
import { getDb } from '@/src/lib/db';
import {
  ensureStarterCredits, getBalance, PARSE_CREDIT_COST, PLAN_CREDIT_COST, SHOT_WRITE_CREDIT_COST,
} from '@/src/lib/credits';
import { listedImageModels } from '@/src/lib/image-model-list';
import { offeredModels, creditsFor, DEFAULT_IMAGE_MODEL } from '@/src/lib/image-models';
import { Badge } from '@/src/components/ui/badge';
import { AdminGrantPanel } from './AdminGrantPanel';
import { BuyCredits } from './BuyCredits';
import { isConfigured as stripeConfigured } from '@/src/lib/stripe';
import { typicalBoardCost, boardsFrom, TYPICAL_BOARD } from '@/src/lib/board-cost';

export const dynamic = 'force-dynamic';

function reasonLabel(reason: string, note?: string | null): string {
  if (reason === 'debit' && note) {
    if (/^Board plan|shots? written$/.test(note)) return 'Writing';
    if (/^Script parse/.test(note)) return 'Reading a script';
  }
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

  // Boards are quoted on the model a new board starts on, and named as such.
  // Where Google does not offer that one, on the cheapest it does.
  const cheapest = imageModels.reduce<(typeof imageModels)[number] | null>(
    (low, model) => (!low || model.credits < low.credits ? model : low), null);
  const quoted = imageModels.find((model) => model.id === DEFAULT_IMAGE_MODEL) ?? cheapest;
  const perImage = quoted?.credits ?? creditsFor(DEFAULT_IMAGE_MODEL);
  const boardsLeft = boardsFrom(balance, perImage);

  return (
    <div className="max-w-3xl mx-auto px-6 py-12 space-y-8">
      <div>
        <h1 className="display text-4xl sm:text-5xl text-stone-950 animate-rise">Billing</h1>
        <p className="mt-1 text-stone-500 text-sm">Credits pay for writing a board and rendering its stills and frames.</p>
      </div>

      {/* Balance */}
      <div className="glass rounded-panel p-6">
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
            <p className={`text-sm font-medium mt-2 ${boardsLeft === 0 ? 'text-amber-700' : 'text-stone-500'}`} data-testid="balance-boards">
              {boardsLeft === 0
                ? `Not enough for a full board. A ${TYPICAL_BOARD.seconds}-second one uses about ${typicalBoardCost(perImage)}.`
                : `Enough for about ${boardsLeft} ${boardsLeft === 1 ? 'board' : 'boards'}${quoted ? ` on ${quoted.label}` : ''}.`}
            </p>
          </>
        )}
      </div>

      {/* Packs */}
      <div className="space-y-3">
        <h2 className="text-xl font-extrabold tracking-tight text-stone-950">Top up</h2>
        <BuyCredits configured={stripeConfigured()} balance={balance} perImage={perImage} />
      </div>

      {/* What things cost */}
      <div className="space-y-3">
        <h2 className="text-xl font-extrabold tracking-tight text-stone-950">What things cost</h2>
        <div className="glass rounded-panel divide-y divide-black/[0.06]">
          {imageModels.map(({ id: model, label, description, credits: cost }) => (
            <div key={model} className="flex items-center justify-between gap-4 px-5 py-3" data-testid={`price-${model}`}>
              <span className="min-w-0">
                <span className="block text-sm font-bold text-stone-950">{label}</span>
                <span className="block text-xs font-medium text-stone-500">{description}</span>
              </span>
              <span className="flex-shrink-0 text-right">
                <span className="num block text-sm font-bold text-stone-950">
                  {cost} {cost === 1 ? 'credit' : 'credits'} a picture
                </span>
                <span className="num block text-xs font-medium text-stone-500">
                  about {typicalBoardCost(cost)} a board
                </span>
              </span>
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 px-5 py-3" data-testid="price-plan">
            <span className="min-w-0">
              <span className="block text-sm font-bold text-stone-950">Planning a board</span>
              <span className="block text-xs font-medium text-stone-500">The look, the cast and the shot list</span>
            </span>
            <span className="num flex-shrink-0 text-sm font-bold text-stone-950">{PLAN_CREDIT_COST} credits</span>
          </div>
          <div className="flex items-center justify-between gap-4 px-5 py-3" data-testid="price-shots">
            <span className="min-w-0">
              <span className="block text-sm font-bold text-stone-950">Writing the shots</span>
              <span className="block text-xs font-medium text-stone-500">Each shot in full, ready to render</span>
            </span>
            <span className="num flex-shrink-0 text-sm font-bold text-stone-950">
              {SHOT_WRITE_CREDIT_COST} {SHOT_WRITE_CREDIT_COST === 1 ? 'credit' : 'credits'} a shot
            </span>
          </div>
          <div className="flex items-center justify-between px-5 py-3">
            <span className="text-sm font-bold text-stone-950">Reading a script</span>
            <span className="num text-sm font-bold text-stone-950">{PARSE_CREDIT_COST} credits</span>
          </div>
        </div>
        <p className="text-xs font-medium text-stone-500">
          A board here means a {TYPICAL_BOARD.seconds}-second film: {TYPICAL_BOARD.frames} frames and {TYPICAL_BOARD.elements} characters,
          places and props, written, read and rendered with its stills. Anything that fails to write or render is refunded.
        </p>
      </div>

      {/* History */}
      <div className="space-y-3">
        <h2 className="text-xl font-extrabold tracking-tight text-stone-950">History</h2>
        {entries.length === 0 ? (
          <div className="glass rounded-panel p-8 text-center">
            <p className="text-sm font-medium text-stone-500">Nothing yet.</p>
          </div>
        ) : (
          <div className="glass rounded-panel divide-y divide-black/[0.06]">
            {entries.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-stone-800">{reasonLabel(entry.reason, entry.note)}</p>
                  {entry.note && entry.note !== reasonLabel(entry.reason, entry.note) && entry.note !== 'Script parse' && <p className="text-xs font-medium text-stone-500 truncate">{entry.note}</p>}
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
