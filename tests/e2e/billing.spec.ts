import { test, expect } from '@playwright/test';
import { signUp, logOut, uniqueEmail, balanceOf, db } from './helpers';
import { debit, grant, InsufficientCreditsError } from '../../src/lib/credits';
import { maybeAutoReload, type Charger } from '../../src/lib/auto-reload';
import { purchaseFromEvent, paymentRefFor } from '../../src/lib/stripe-purchase';

/**
 * Purchase-path guards.
 *
 * Real card flows need Stripe, so these cover what can go wrong on our side:
 * the webhook refusing unsigned requests, and — the expensive one — a replayed
 * webhook crediting twice. Stripe retries deliveries as a matter of course, so
 * that path is exercised in production whether we test it or not.
 */
test.describe('billing', () => {
  test('the webhook rejects a request with no signature', async ({ page }) => {
    const res = await page.request.post('/api/billing/webhook', {
      data: { type: 'checkout.session.completed' },
    });
    // 400 when Stripe is configured (missing signature), 503 when it isn't.
    expect([400, 503]).toContain(res.status());
  });

  test('the webhook rejects a forged signature', async ({ page }) => {
    const res = await page.request.post('/api/billing/webhook', {
      headers: { 'stripe-signature': 't=1,v1=deadbeef' },
      data: { type: 'checkout.session.completed' },
    });
    expect(res.ok()).toBeFalsy();
  });

  test('a replayed payment credits exactly once', async ({ page }) => {
    // Asserted against the grant primitive the webhook uses, since a genuine
    // signed delivery can't be forged here. The unique payment_ref is what
    // makes a Stripe retry a no-op.
    const email = uniqueEmail();
    await signUp(page, email);
    const user = await db().user.findUnique({ where: { email }, select: { id: true } });
    const before = await balanceOf(email);

    const paymentRef = `stripe:evt_test_${Date.now()}`;
    const row = {
      user_id: user!.id,
      delta: 150,
      reason: 'purchase',
      payment_ref: paymentRef,
      note: '150 credits (small)',
    };

    await db().creditLedger.createMany({ data: [row], skipDuplicates: true });
    await db().creditLedger.createMany({ data: [row], skipDuplicates: true }); // redelivery
    await db().creditLedger.createMany({ data: [row], skipDuplicates: true }); // and again

    expect(await balanceOf(email)).toBe(before + 150);
  });

  test('checkout needs a signed-in user', async ({ page }) => {
    await signUp(page, uniqueEmail());
    await logOut(page.request);
    const res = await page.request.post('/api/billing/checkout', {
      data: { pack: 'small' },
    });
    expect(res.status()).toBe(401);
  });

  test('an unknown pack is refused', async ({ page }) => {
    await signUp(page, uniqueEmail());
    const res = await page.request.post('/api/billing/checkout', {
      data: { pack: 'not-a-pack' },
    });
    // 422 for a bad pack; 503 if Stripe isn't configured here at all.
    expect([422, 503]).toContain(res.status());
  });

  test('auto top-up defaults to off and can be set', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);

    const initial = await page.request.get('/api/billing/auto-reload');
    expect(initial.ok()).toBeTruthy();
    expect((await initial.json()).pack).toBeNull();

    const set = await page.request.post('/api/billing/auto-reload', {
      data: { pack: 'medium', threshold: 40 },
    });
    expect(set.ok()).toBeTruthy();
    const body = await set.json() as { pack: string; threshold: number };
    expect(body.pack).toBe('medium');
    expect(body.threshold).toBe(40);

    const off = await page.request.post('/api/billing/auto-reload', { data: { pack: null } });
    expect((await off.json()).pack).toBeNull();
  });

  test('auto top-up rejects an unknown pack', async ({ page }) => {
    await signUp(page, uniqueEmail());
    const res = await page.request.post('/api/billing/auto-reload', {
      data: { pack: 'gigantic' },
    });
    expect(res.status()).toBe(422);
  });

  test("a member cannot read another member's auto top-up settings", async ({ page }) => {
    const first = uniqueEmail('first');
    await signUp(page, first);
    await page.request.post('/api/billing/auto-reload', { data: { pack: 'large' } });
    await logOut(page.request);

    const second = uniqueEmail('second');
    await signUp(page, second);
    const res = await page.request.get('/api/billing/auto-reload');
    expect((await res.json()).pack).toBeNull();
  });
});

/**
 * The money paths, run against the real database with a stand-in for Stripe.
 *
 * These call the same functions the routes do. What they guard is not whether
 * Stripe works but what this app does with one payment arriving twice, or
 * several requests arriving at once.
 */
test.describe('billing, with payments stood in for', () => {
  async function member(page: import('@playwright/test').Page) {
    const email = uniqueEmail();
    await signUp(page, email);
    const user = await db().user.findUnique({ where: { email }, select: { id: true } });
    return { email, uid: user!.id, session: { uid: user!.id, role: 'MEMBER' as const } };
  }

  /** Puts the balance at exactly `target` with one ledger row. */
  async function setBalance(email: string, uid: string, target: number) {
    const current = await balanceOf(email);
    if (current !== target) {
      await db().creditLedger.create({ data: { user_id: uid, delta: target - current, reason: 'grant', note: 'test' } });
    }
  }

  async function autoTopUp(uid: string, pack: string | null, threshold = 25) {
    await db().user.update({
      where: { id: uid },
      data: {
        auto_reload_pack: pack,
        auto_reload_threshold: threshold,
        stripe_customer_id: 'cus_test',
        auto_reload_failed_at: null,
        auto_reload_started_at: null,
      },
    });
  }

  /** A card that always works, counting how often it is charged. */
  function card(status = 'succeeded') {
    const charges: string[] = [];
    const charge: Charger = async () => {
      const id = `pi_test_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
      charges.push(id);
      // Long enough for requests arriving together to overlap.
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { id, status };
    };
    return { charges, charge };
  }

  test('one checkout reported as two events credits once', async ({ page }) => {
    const { email, uid } = await member(page);
    const before = await balanceOf(email);
    const intentId = `pi_test_${Date.now()}`;
    const metadata = { loomer_user_id: uid, pack_id: 'medium', credits: '400' };

    // What Stripe sends for one hosted Checkout: the session, then the payment.
    const events = [
      { id: `evt_a_${Date.now()}`, type: 'checkout.session.completed', data: { object: { payment_status: 'paid', payment_intent: intentId, metadata } } },
      { id: `evt_b_${Date.now()}`, type: 'payment_intent.succeeded', data: { object: { id: intentId, metadata } } },
    ];
    for (const event of events) {
      const purchase = purchaseFromEvent(event);
      expect(purchase.kind).toBe('purchase');
      if (purchase.kind !== 'purchase') continue;
      await grant(db(), purchase.userId, purchase.credits, 'purchase', { paymentRef: purchase.paymentRef });
    }

    expect(await balanceOf(email)).toBe(before + 400);
  });

  test('renders started together cannot overdraw the balance', async ({ page }) => {
    const { email, uid, session } = await member(page);
    await setBalance(email, uid, 5);

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => debit(db(), session, 5)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(InsufficientCreditsError);
    }
    expect(await balanceOf(email)).toBe(0);
  });

  test('a busy render starts one automatic charge, not one per debit', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 10);
    await autoTopUp(uid, 'small');
    const { charges, charge } = card();

    const outcomes = await Promise.all(
      Array.from({ length: 6 }, () => maybeAutoReload(db(), uid, { charge })),
    );

    expect(charges).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === 'charged')).toHaveLength(1);
    expect(await balanceOf(email)).toBe(160);

    // The webhook then reports the same payment. It must add nothing.
    await grant(db(), uid, 150, 'purchase', { paymentRef: paymentRefFor(charges[0]!) });
    expect(await balanceOf(email)).toBe(160);
  });

  test('automatic top-up covers a render the balance cannot', async ({ page }) => {
    const { email, uid, session } = await member(page);
    await setBalance(email, uid, 30);
    await autoTopUp(uid, 'small');
    const { charges, charge } = card();

    // 30 is above the threshold of 25, so nothing would have topped up before.
    await expect(debit(db(), session, 42, { charge })).resolves.toBe(42);

    // The background check after the debit must not charge again: 138 is plenty.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(charges).toHaveLength(1);
    expect(await balanceOf(email)).toBe(30 + 150 - 42);
  });

  test('a render bigger than one pack is refused without charging', async ({ page }) => {
    const { email, uid, session } = await member(page);
    await setBalance(email, uid, 30);
    await autoTopUp(uid, 'small');
    const { charges, charge } = card();

    await expect(debit(db(), session, 500, { charge })).rejects.toBeInstanceOf(InsufficientCreditsError);

    expect(charges).toHaveLength(0);
    expect(await balanceOf(email)).toBe(30);
  });

  test('with automatic top-up off, a short balance is refused as before', async ({ page }) => {
    const { email, uid, session } = await member(page);
    await setBalance(email, uid, 30);
    const { charges, charge } = card();

    await expect(debit(db(), session, 42, { charge })).rejects.toBeInstanceOf(InsufficientCreditsError);

    expect(charges).toHaveLength(0);
    expect(await balanceOf(email)).toBe(30);
  });

  test('a declined card is not tried again on the next debit', async ({ page }) => {
    const { email, uid, session } = await member(page);
    await setBalance(email, uid, 10);
    await autoTopUp(uid, 'small');
    let attempts = 0;
    const declined: Charger = async () => { attempts++; throw new Error('Your card was declined.'); };

    const first = await maybeAutoReload(db(), uid, { charge: declined });
    const second = await maybeAutoReload(db(), uid, { charge: declined });

    expect(first.status).toBe('failed');
    expect(second.status).toBe('failed');
    expect(attempts).toBe(1);
    // The render the card couldn't cover is refused, not left hanging.
    await expect(debit(db(), session, 42, { charge: declined })).rejects.toBeInstanceOf(InsufficientCreditsError);
    expect(attempts).toBe(1);
    expect(await balanceOf(email)).toBe(10);
  });

  test('a charge still settling is credited once, when Stripe confirms it', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 10);
    await autoTopUp(uid, 'small');
    const { charges, charge } = card('processing');

    const first = await maybeAutoReload(db(), uid, { charge });
    expect(first).toEqual({ status: 'charged', credits: 150, granted: false });
    expect(await balanceOf(email)).toBe(10);

    // Still under the threshold, but a charge is on its way.
    const second = await maybeAutoReload(db(), uid, { charge });
    expect(second.status).toBe('in_flight');
    expect(charges).toHaveLength(1);

    await grant(db(), uid, 150, 'purchase', { paymentRef: paymentRefFor(charges[0]!) });
    await grant(db(), uid, 150, 'purchase', { paymentRef: paymentRefFor(charges[0]!) }); // redelivery
    expect(await balanceOf(email)).toBe(160);
  });
});
