/**
 * Credit accounting.
 *
 * Users buy credits; generation spends them. The ledger is append-only and the
 * balance is always derived, so a failed write can never silently corrupt a
 * balance. See docs/decisions/REVISIT-billing.md for the pricing rationale.
 *
 * This module deliberately knows nothing about payment providers — it only
 * moves credits. Purchases call `grant` once money has settled.
 */

import { Prisma, type PrismaClient } from '@prisma/client';
import type { Charger } from './auto-reload';
import { KNOWN_IMAGE_MODELS, creditsFor } from './image-models';
import type { Session } from './auth.js';

/**
 * Credits charged per generated image, by model. Roughly 2x the API cost —
 * integers, so cheaper models are slightly better value, which is the nudge
 * we want. The prices themselves live with the models in image-models.ts;
 * update them alongside docs/decisions/REVISIT-billing.md when Google
 * reprices. A model with no price there is charged the top rate.
 */
export const IMAGE_CREDIT_COST: Record<string, number> = Object.fromEntries(
  KNOWN_IMAGE_MODELS.map((model) => [model.id, model.credits]),
);

export { PARSE_CREDIT_COST, PLAN_CREDIT_COST, SHOT_WRITE_CREDIT_COST } from './board-cost';

/** Credits per voice-over line rendered (ElevenLabs bills per character). */
export const VO_CREDIT_COST = 1;

/**
 * Credits granted to a new account: enough to take one 30-second board from
 * script to frames on the default model (64), with room to redo three frames.
 * A unit check holds it to that, so a price change can't quietly leave a new
 * user stranded part way through their first board.
 */
export const SIGNUP_BONUS_CREDITS = 70;

export function imageCost(model: string | null | undefined): number {
  return creditsFor(model);
}

/** Cost of generating `count` images with `model`. */
export function imagesCost(model: string | null | undefined, count: number): number {
  return imageCost(model) * Math.max(0, count);
}

/**
 * Admins generate for free — it's the owner's own API key. The exemption is
 * still recorded as a zero-delta ledger note so usage stays visible.
 */
export function isExempt(session: Pick<Session, 'role'>): boolean {
  return session.role === 'ADMIN';
}

export async function getBalance(db: PrismaClient, userId: string): Promise<number> {
  const result = await db.creditLedger.aggregate({
    where: { user_id: userId },
    _sum: { delta: true },
  });
  return result._sum.delta ?? 0;
}

export type LedgerReason = 'purchase' | 'grant' | 'signup_bonus' | 'debit' | 'refund';

/** Add credits. `paymentRef` makes the write idempotent for payment webhooks. */
export async function grant(
  db: PrismaClient,
  userId: string,
  amount: number,
  reason: Extract<LedgerReason, 'purchase' | 'grant' | 'signup_bonus'>,
  opts: { paymentRef?: string; note?: string } = {},
): Promise<void> {
  if (amount <= 0) return;
  const data = {
    user_id: userId,
    delta: amount,
    reason,
    ...(opts.paymentRef ? { payment_ref: opts.paymentRef } : {}),
    ...(opts.note ? { note: opts.note } : {}),
  };
  if (opts.paymentRef) {
    // Replayed webhook: the unique constraint on payment_ref makes this a
    // no-op rather than a double credit.
    await db.creditLedger.createMany({ data: [data], skipDuplicates: true });
    return;
  }
  await db.creditLedger.create({ data });
}

/**
 * Give an account its starter credits if it has never had any.
 *
 * Idempotent via the unique `payment_ref`, so it's safe to call on any path.
 * This is what stops accounts that predate the credit system — which have no
 * ledger rows at all — from being locked out at a zero balance.
 */
export async function ensureStarterCredits(db: PrismaClient, userId: string): Promise<void> {
  await db.creditLedger.createMany({
    data: [{
      user_id: userId,
      delta: SIGNUP_BONUS_CREDITS,
      reason: 'signup_bonus',
      payment_ref: starterCreditRef(userId),
      note: 'Welcome credits',
    }],
    skipDuplicates: true,
  });
}

/** Ledger key for an account's one-and-only starter grant. */
export function starterCreditRef(userId: string): string {
  return `signup:${userId}`;
}

export class InsufficientCreditsError extends Error {
  constructor(public required: number, public balance: number) {
    super(`Needs ${required} credits, balance is ${balance}`);
    this.name = 'InsufficientCreditsError';
  }
}

/**
 * Postgres refusing one of two transactions that read and wrote the same
 * balance. Through the pg driver adapter it arrives as a DriverAdapterError
 * whose message is `TransactionWriteConflict` and whose cause carries the
 * database's own code, 40001; without the adapter Prisma reports P2034.
 */
function isWriteConflict(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const read = (from: object, key: string) => (key in from ? String((from as Record<string, unknown>)[key]) : '');
  const cause = 'cause' in err && typeof err.cause === 'object' && err.cause !== null ? err.cause : {};
  const codes = [read(err, 'code'), read(cause, 'originalCode'), read(cause, 'kind')];
  if (codes.some((code) => code === 'P2034' || code === '40001' || code === '40P01' || code === 'TransactionWriteConflict')) return true;
  return /could not serialize|write ?conflict|deadlock/i.test(`${read(err, 'message')} ${read(cause, 'originalMessage')}`);
}

/**
 * Reads the balance and writes the debit as one step.
 *
 * Read-then-write as two statements let two renders started together both see
 * the same balance and both spend it, leaving the account overdrawn by work
 * that had already been sent to the image model. A serializable transaction
 * makes the database refuse one of them, and that one is tried again against
 * the balance the other left behind.
 */
async function spend(
  db: PrismaClient,
  userId: string,
  amount: number,
  opts: { storyboardId?: string; note?: string },
): Promise<{ ok: true } | { ok: false; balance: number }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(async (tx) => {
        const sum = await tx.creditLedger.aggregate({ where: { user_id: userId }, _sum: { delta: true } });
        const balance = sum._sum.delta ?? 0;
        if (balance < amount) return { ok: false as const, balance };
        await tx.creditLedger.create({
          data: {
            user_id: userId,
            delta: -amount,
            reason: 'debit',
            ...(opts.storyboardId ? { storyboard_id: opts.storyboardId } : {}),
            ...(opts.note ? { note: opts.note } : {}),
          },
        });
        return { ok: true as const };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (err) {
      if (attempt < 9 && isWriteConflict(err)) {
        // A short, uneven wait so the same two requests don't collide again.
        await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1) + Math.random() * 25));
        continue;
      }
      throw err;
    }
  }
}

/**
 * Spend credits up front, before the API call that costs money.
 *
 * Throws InsufficientCreditsError when the balance won't cover it. Admins are
 * exempt and this is a no-op returning 0.
 *
 * With automatic top-up on, a balance that falls short is topped up first and
 * the debit tried once more, so the render goes ahead instead of stopping at
 * a paywall the user already agreed to pay through. `charge` stands in for
 * Stripe in tests.
 */
export async function debit(
  db: PrismaClient,
  session: Pick<Session, 'uid' | 'role'>,
  amount: number,
  opts: { storyboardId?: string; note?: string; charge?: Charger } = {},
): Promise<number> {
  if (isExempt(session) || amount <= 0) return 0;

  // Accounts created before credits existed get their starter grant here, so
  // the first thing they generate isn't a paywall.
  await ensureStarterCredits(db, session.uid);

  const reload = (need?: number) =>
    import('@/src/lib/auto-reload')
      .then(({ maybeAutoReload }) => maybeAutoReload(db, session.uid, {
        ...(need !== undefined ? { need } : {}),
        ...(opts.charge ? { charge: opts.charge } : {}),
      }))
      .catch(() => null); // auto top-up is best-effort by design

  let spent = await spend(db, session.uid, amount, opts);
  if (!spent.ok) {
    const outcome = await reload(amount);
    if (outcome?.status === 'charged' && outcome.granted) {
      spent = await spend(db, session.uid, amount, opts);
    }
  }
  if (!spent.ok) throw new InsufficientCreditsError(amount, spent.balance);

  // Top up in the background if this debit crossed the user's threshold.
  // Deliberately not awaited and never allowed to throw: a card problem must
  // not fail the generation the user just paid for.
  void reload();

  return amount;
}

/**
 * Charge for work that is already done, as far as the balance goes.
 *
 * For the rare request that only learns its price at the end: a board the
 * model wrote in one pass, whose shots could not be counted beforehand. The
 * work cannot be handed back, so a balance that falls short is taken to zero
 * and the rest is let go. Returns what was charged.
 */
export async function debitUpTo(
  db: PrismaClient,
  session: Pick<Session, 'uid' | 'role'>,
  amount: number,
  opts: { storyboardId?: string; note?: string; charge?: Charger } = {},
): Promise<number> {
  try {
    return await debit(db, session, amount, opts);
  } catch (err) {
    if (!(err instanceof InsufficientCreditsError)) throw err;
    if (err.balance <= 0) return 0;
    try {
      return await debit(db, session, err.balance, opts);
    } catch (again) {
      // Spent elsewhere in between. Nothing left to take.
      if (again instanceof InsufficientCreditsError) return 0;
      throw again;
    }
  }
}

/**
 * Give back credits for work that failed. Users must never pay for an error —
 * a failed render is exactly when someone is least willing to be charged.
 */
export async function refund(
  db: PrismaClient,
  session: Pick<Session, 'uid' | 'role'>,
  amount: number,
  opts: { storyboardId?: string; note?: string } = {},
): Promise<void> {
  if (isExempt(session) || amount <= 0) return;
  await db.creditLedger.create({
    data: {
      user_id: session.uid,
      delta: amount,
      reason: 'refund',
      ...(opts.storyboardId ? { storyboard_id: opts.storyboardId } : {}),
      ...(opts.note ? { note: opts.note } : {}),
    },
  });
}

/** Shape returned to the client when a route refuses for lack of credits. */
export function insufficientPayload(err: InsufficientCreditsError) {
  return {
    error: `Not enough credits. This needs ${err.required} and you have ${err.balance}.`,
    code: 'INSUFFICIENT_CREDITS' as const,
    required: err.required,
    balance: err.balance,
  };
}
