/**
 * Automatic top-up.
 *
 * Charges the saved card for the user's chosen pack when their balance runs
 * low, so a director doesn't hit a paywall in the middle of rendering a board.
 * It runs in two places: after a debit that crossed the threshold, and before
 * a debit the balance can't cover (see `debit` in credits.ts).
 *
 * Three properties matter more than anything else here:
 *
 *  - **It can never fail the generation that triggered it.** Every path
 *    returns rather than throws.
 *  - **One shortfall is one charge.** A render debits many times in a few
 *    seconds, and each debit lands here. A claim on the user row lets exactly
 *    one of them charge; the rest see a charge already on its way.
 *  - **One charge is one grant.** A charge that settles at once is credited
 *    here, so the render waiting on it can go ahead. Stripe then reports the
 *    same payment to the webhook, which grants under the same ledger key and
 *    so does nothing.
 */

import type { PrismaClient } from '@prisma/client';
import { paymentRefFor } from '@/src/lib/stripe-purchase';

/** Stop retrying after a decline until the user does something about it. */
const RETRY_AFTER_FAILURE_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * How long a charge may stay "on its way" before another is allowed. Longer
 * than Stripe takes to settle a card or deliver a webhook, short enough that
 * a lost webhook doesn't switch auto top-up off for good.
 */
const CLAIM_LIFETIME_MS = 10 * 60 * 1000;

export type AutoReloadOutcome =
  | { status: 'off' }
  | { status: 'not_needed' }
  /** Another request's charge is already on its way. */
  | { status: 'in_flight' }
  /** One pack would not cover what this render needs, so nothing was charged. */
  | { status: 'not_enough' }
  /** Charged. `granted` says whether the credits are already in the ledger. */
  | { status: 'charged'; credits: number; granted: boolean }
  | { status: 'failed'; reason: string };

/** A settled or pending charge, as much of a PaymentIntent as this needs. */
export type Charge = { id: string; status: string };

export type Charger = (input: {
  customerId: string;
  userId: string;
  pack: { id: string; credits: number; pence: number };
  idempotencyKey: string;
}) => Promise<Charge | null>;

export type ReloadDecision = 'off' | 'backing_off' | 'in_flight' | 'not_needed' | 'not_enough' | 'charge';

/**
 * Whether to charge, from what is known about the account. Pure.
 *
 * `need` is what a render about to be refused requires. With it, the question
 * is whether one pack would let that render go ahead. Without it, the question
 * is whether the balance has dropped under the user's threshold.
 */
export function reloadDecision(input: {
  packCredits: number | null;
  hasCustomer: boolean;
  failedAt: Date | null;
  startedAt: Date | null;
  balance: number;
  threshold: number;
  need?: number;
  now: Date;
}): ReloadDecision {
  const { packCredits, hasCustomer, failedAt, startedAt, balance, threshold, need, now } = input;
  if (packCredits === null || !hasCustomer) return 'off';
  // A declined card shouldn't be retried on every single debit.
  if (failedAt && now.getTime() - failedAt.getTime() < RETRY_AFTER_FAILURE_MS) return 'backing_off';
  if (startedAt && now.getTime() - startedAt.getTime() < CLAIM_LIFETIME_MS) return 'in_flight';
  if (need !== undefined) {
    if (balance >= need) return 'not_needed';
    // Charging and still refusing the render would be the worst of both.
    return balance + packCredits >= need ? 'charge' : 'not_enough';
  }
  return balance < threshold ? 'charge' : 'not_needed';
}

/** Charges the customer's saved card through Stripe. Null when there is no card. */
const stripeCharger: Charger = async ({ customerId, userId, pack, idempotencyKey }) => {
  // Imported lazily so the Stripe SDK stays out of every route that debits.
  const { stripe } = await import('@/src/lib/stripe');
  const client = stripe();
  const methods = await client.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 });
  const paymentMethod = methods.data[0];
  if (!paymentMethod) return null;

  const intent = await client.paymentIntents.create(
    {
      amount: pack.pence,
      currency: 'gbp',
      customer: customerId,
      payment_method: paymentMethod.id,
      off_session: true,
      confirm: true,
      description: `Loomer auto top-up: ${pack.credits} credits`,
      metadata: {
        loomer_user_id: userId,
        pack_id: pack.id,
        credits: String(pack.credits),
        auto_reload: 'true',
      },
    },
    // A retry of this same request, by the SDK or the network, is one charge.
    { idempotencyKey },
  );
  return { id: intent.id, status: intent.status };
};

/**
 * Charges the saved card if the account needs it. Safe to call around every
 * debit; cheap when auto top-up is off.
 *
 * `need` asks for a top-up that would cover a render of that many credits.
 * `charge` and `now` exist so tests can stand in for Stripe and the clock.
 */
export async function maybeAutoReload(
  db: PrismaClient,
  userId: string,
  opts: { need?: number; charge?: Charger; now?: Date } = {},
): Promise<AutoReloadOutcome> {
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        auto_reload_pack: true,
        auto_reload_threshold: true,
        auto_reload_failed_at: true,
        auto_reload_started_at: true,
        stripe_customer_id: true,
      },
    });
    if (!user?.auto_reload_pack || !user.stripe_customer_id) return { status: 'off' };

    const { packById, isConfigured } = await import('@/src/lib/stripe');
    const pack = packById(user.auto_reload_pack);
    if (!pack) return { status: 'failed', reason: `unknown pack ${user.auto_reload_pack}` };
    if (!opts.charge && !isConfigured()) return { status: 'failed', reason: 'stripe not configured' };

    const sum = await db.creditLedger.aggregate({ where: { user_id: userId }, _sum: { delta: true } });
    const now = opts.now ?? new Date();
    const decision = reloadDecision({
      packCredits: pack.credits,
      hasCustomer: true,
      failedAt: user.auto_reload_failed_at,
      startedAt: user.auto_reload_started_at,
      balance: sum._sum.delta ?? 0,
      threshold: user.auto_reload_threshold,
      ...(opts.need !== undefined ? { need: opts.need } : {}),
      now,
    });
    if (decision === 'off') return { status: 'off' };
    if (decision === 'backing_off') return { status: 'failed', reason: 'recent failure, backing off' };
    if (decision === 'in_flight') return { status: 'in_flight' };
    if (decision === 'not_needed') return { status: 'not_needed' };
    if (decision === 'not_enough') return { status: 'not_enough' };

    // Take the claim. The condition is checked by the database in the same
    // statement that sets it, so of any number of requests arriving together
    // exactly one gets a count of 1.
    const claim = await db.user.updateMany({
      where: {
        id: userId,
        OR: [
          { auto_reload_started_at: null },
          { auto_reload_started_at: { lt: new Date(now.getTime() - CLAIM_LIFETIME_MS) } },
        ],
      },
      data: { auto_reload_started_at: now },
    });
    if (claim.count === 0) return { status: 'in_flight' };

    let charge: Charge | null;
    try {
      charge = await (opts.charge ?? stripeCharger)({
        customerId: user.stripe_customer_id,
        userId,
        pack,
        idempotencyKey: `auto-reload:${userId}:${now.getTime()}`,
      });
    } catch (err) {
      await markFailed(db, userId, now);
      return { status: 'failed', reason: err instanceof Error ? err.message.slice(0, 200) : 'charge failed' };
    }
    if (!charge) {
      await markFailed(db, userId, now);
      return { status: 'failed', reason: 'no saved card' };
    }

    if (charge.status !== 'succeeded') {
      // Still settling. The webhook credits it and clears the claim; until
      // then the claim stops a second charge.
      return { status: 'charged', credits: pack.credits, granted: false };
    }

    const { grant } = await import('@/src/lib/credits');
    await grant(db, userId, pack.credits, 'purchase', {
      paymentRef: paymentRefFor(charge.id),
      note: `${pack.credits} credits (${pack.id}, automatic top-up)`,
    });
    await db.user
      .update({ where: { id: userId }, data: { auto_reload_started_at: null, auto_reload_failed_at: null } })
      .catch(() => { /* the claim expires by itself */ });
    return { status: 'charged', credits: pack.credits, granted: true };
  } catch (err) {
    return { status: 'failed', reason: err instanceof Error ? err.message.slice(0, 200) : 'auto top-up failed' };
  }
}

async function markFailed(db: PrismaClient, userId: string, at: Date): Promise<void> {
  await db.user
    .update({ where: { id: userId }, data: { auto_reload_failed_at: at, auto_reload_started_at: null } })
    .catch(() => { /* best effort */ });
}
