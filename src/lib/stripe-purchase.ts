/**
 * Reads a Stripe webhook event as a credit purchase.
 *
 * Pure: no Stripe SDK, no database. The webhook route verifies the signature
 * and then asks this what, if anything, the event bought.
 *
 * One payment reaches the webhook more than once. Hosted Checkout sends
 * `checkout.session.completed` and, for the same money,
 * `payment_intent.succeeded`; Stripe also redelivers any event it is unsure
 * arrived. So the ledger key is the payment, never the event: every event
 * about one payment produces the same `paymentRef`, and the unique column
 * turns the second and later ones into no-ops. Keyed on the event id, a
 * single checkout credited the account twice.
 */

export type StripeEventLike = {
  id: string;
  type: string;
  data: { object: unknown };
};

export type PurchaseReading =
  | { kind: 'purchase'; userId: string; credits: number; packId: string; paymentRef: string; auto: boolean }
  | { kind: 'ignored'; why: string };

const PURCHASE_EVENTS = new Set(['checkout.session.completed', 'payment_intent.succeeded']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The ledger key for a payment intent. Shared with auto top-up, which grants as soon as its charge settles. */
export function paymentRefFor(paymentIntentId: string): string {
  return `stripe:${paymentIntentId}`;
}

/** The payment intent behind an event's object, when it has one. */
function paymentIntentOf(type: string, object: Record<string, unknown>): string | null {
  if (type === 'payment_intent.succeeded') {
    return typeof object['id'] === 'string' ? object['id'] : null;
  }
  const intent = object['payment_intent'];
  if (typeof intent === 'string') return intent;
  if (isRecord(intent) && typeof intent['id'] === 'string') return intent['id'];
  return null;
}

export function purchaseFromEvent(event: StripeEventLike): PurchaseReading {
  if (!PURCHASE_EVENTS.has(event.type)) return { kind: 'ignored', why: 'not a purchase event' };
  const object = event.data.object;
  if (!isRecord(object)) return { kind: 'ignored', why: 'no object' };

  // A Checkout session that isn't paid yet (a delayed payment method) is not
  // a purchase. The payment_intent.succeeded that follows is.
  if ('payment_status' in object && object['payment_status'] !== 'paid') {
    return { kind: 'ignored', why: 'unpaid session' };
  }

  const metadata = isRecord(object['metadata']) ? object['metadata'] : {};
  const userId = metadata['loomer_user_id'];
  const credits = Number(metadata['credits']);
  if (typeof userId !== 'string' || !userId || !Number.isInteger(credits) || credits <= 0) {
    return { kind: 'ignored', why: 'no loomer metadata' };
  }

  const intent = paymentIntentOf(event.type, object);
  return {
    kind: 'purchase',
    userId,
    credits,
    packId: typeof metadata['pack_id'] === 'string' ? metadata['pack_id'] : 'unknown',
    // No payment intent is not expected for a paid one-off purchase; the event
    // id still stops a redelivery of this one event paying out twice.
    paymentRef: intent ? paymentRefFor(intent) : `stripe:${event.id}`,
    auto: metadata['auto_reload'] === 'true',
  };
}
