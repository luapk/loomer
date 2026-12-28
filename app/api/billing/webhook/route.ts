import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { getDb } from '@/src/lib/db';
import { grant } from '@/src/lib/credits';
import { stripe, isConfigured } from '@/src/lib/stripe';
import { purchaseFromEvent } from '@/src/lib/stripe-purchase';

export const dynamic = 'force-dynamic';

/**
 * Stripe webhook — the ONLY place credits are granted for a payment.
 *
 * Never trust the browser redirect for this: a user who closes the tab must
 * still be credited, and a forged return URL must credit nobody.
 *
 * Idempotency comes from the database, not from bookkeeping here. Every grant
 * carries the payment's id as `payment_ref`, which is unique. Stripe retries
 * deliveries and sends two events for one checkout; neither may pay out twice.
 *
 * This route is deliberately unauthenticated: the signature IS the auth.
 */
export async function POST(request: NextRequest) {
  if (!isConfigured()) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 503 });
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    // Without the secret we cannot verify anything, so we must not act.
    return NextResponse.json({ error: 'STRIPE_WEBHOOK_SECRET is not set' }, { status: 503 });
  }

  const signature = request.headers.get('stripe-signature');
  if (!signature) {
    return NextResponse.json({ error: 'Missing stripe-signature' }, { status: 400 });
  }

  // Raw body — a parsed-and-reserialised body has different bytes and fails
  // signature verification.
  const raw = await request.text();

  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(raw, signature, secret);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `Signature verification failed: ${message}` }, { status: 400 });
  }

  const db = getDb();

  // Both a hosted Checkout and an automatic top-up arrive here, and one
  // payment can arrive as two events. See stripe-purchase.ts.
  const purchase = purchaseFromEvent(event);
  if (purchase.kind === 'purchase') {
    const { userId, credits, packId, paymentRef } = purchase;

    const user = await db.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) {
      return NextResponse.json({ received: true, ignored: 'unknown user' });
    }

    await grant(db, userId, credits, 'purchase', {
      // The payment, not the event: every event about this payment carries the
      // same key, and the unique constraint makes all but the first a no-op.
      paymentRef,
      note: `${credits} credits (${packId})`,
    });

    // A successful charge clears any earlier auto top-up failure, and the
    // claim an automatic charge took while it was on its way.
    await db.user.update({
      where: { id: userId },
      data: { auto_reload_failed_at: null, ...(purchase.auto ? { auto_reload_started_at: null } : {}) },
    }).catch(() => { /* non-critical */ });

    return NextResponse.json({ received: true, credited: credits });
  }

  // Everything else is acknowledged, so Stripe stops retrying, and ignored.
  return NextResponse.json({ received: true, ignored: purchase.why });
}
