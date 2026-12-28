/** Unit checks for reading a Stripe event as a credit purchase. */
import { purchaseFromEvent, paymentRefFor } from '../src/lib/stripe-purchase.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const metadata = { loomer_user_id: 'user-1', pack_id: 'medium', credits: '400' };
const session = (over: Record<string, unknown> = {}) => ({
  id: 'evt_session', type: 'checkout.session.completed',
  data: { object: { id: 'cs_1', payment_status: 'paid', payment_intent: 'pi_123', metadata, ...over } },
});
const intent = (over: Record<string, unknown> = {}) => ({
  id: 'evt_intent', type: 'payment_intent.succeeded',
  data: { object: { id: 'pi_123', metadata, ...over } },
});

const fromSession = purchaseFromEvent(session());
const fromIntent = purchaseFromEvent(intent());
check('a paid checkout is a purchase', fromSession.kind === 'purchase' && fromSession.credits === 400 && fromSession.userId === 'user-1');
check('so is the payment behind it', fromIntent.kind === 'purchase' && fromIntent.credits === 400);
check('the two events for one payment share a ledger key',
  fromSession.kind === 'purchase' && fromIntent.kind === 'purchase' && fromSession.paymentRef === fromIntent.paymentRef,
  JSON.stringify([fromSession, fromIntent]));
check('and the key is the payment, not the event', fromSession.kind === 'purchase' && fromSession.paymentRef === paymentRefFor('pi_123') && !fromSession.paymentRef.includes('evt_'));
check('a redelivery under a new event id keeps the key',
  (() => { const again = purchaseFromEvent({ ...session(), id: 'evt_other' }); return again.kind === 'purchase' && fromSession.kind === 'purchase' && again.paymentRef === fromSession.paymentRef; })());
check('an expanded payment intent is read too',
  (() => { const read = purchaseFromEvent(session({ payment_intent: { id: 'pi_123' } })); return read.kind === 'purchase' && read.paymentRef === paymentRefFor('pi_123'); })());
check('a different payment has a different key',
  (() => { const other = purchaseFromEvent(intent({ id: 'pi_999' })); return other.kind === 'purchase' && fromIntent.kind === 'purchase' && other.paymentRef !== fromIntent.paymentRef; })());
check('with no payment intent the event id stands in',
  (() => { const read = purchaseFromEvent(session({ payment_intent: null })); return read.kind === 'purchase' && read.paymentRef === 'stripe:evt_session'; })());

check('an unpaid session is not a purchase', purchaseFromEvent(session({ payment_status: 'unpaid' })).kind === 'ignored');
check('a payment with no loomer metadata is ignored', purchaseFromEvent(intent({ metadata: {} })).kind === 'ignored');
check('missing metadata altogether is ignored', purchaseFromEvent(intent({ metadata: undefined })).kind === 'ignored');
check('credits that are not a whole positive number are ignored',
  purchaseFromEvent(intent({ metadata: { ...metadata, credits: '0' } })).kind === 'ignored'
  && purchaseFromEvent(intent({ metadata: { ...metadata, credits: '12.5' } })).kind === 'ignored'
  && purchaseFromEvent(intent({ metadata: { ...metadata, credits: 'lots' } })).kind === 'ignored');
check('other events are ignored', purchaseFromEvent({ id: 'evt_x', type: 'charge.refunded', data: { object: { metadata } } }).kind === 'ignored');
check('an event with no object is ignored', purchaseFromEvent({ id: 'evt_x', type: 'payment_intent.succeeded', data: { object: null } }).kind === 'ignored');
check('an automatic top-up is marked as one',
  (() => { const read = purchaseFromEvent(intent({ metadata: { ...metadata, auto_reload: 'true' } })); return read.kind === 'purchase' && read.auto; })());
check('a checkout is not', fromSession.kind === 'purchase' && !fromSession.auto);
check('a missing pack id is recorded as unknown',
  (() => { const read = purchaseFromEvent(intent({ metadata: { loomer_user_id: 'u', credits: '150' } })); return read.kind === 'purchase' && read.packId === 'unknown'; })());

console.log(
  fail === 0
    ? `\x1b[32m  ✔ stripe purchase: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
