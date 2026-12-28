/** Unit checks for deciding when automatic top-up charges a card. */
import { reloadDecision } from '../src/lib/auto-reload.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const now = new Date('2026-12-28T12:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const base = {
  packCredits: 150 as number | null,
  hasCustomer: true,
  failedAt: null as Date | null,
  startedAt: null as Date | null,
  balance: 10,
  threshold: 25,
  now,
};

// After a debit: is the balance under the threshold?
check('under the threshold charges', reloadDecision(base) === 'charge');
check('at the threshold does not', reloadDecision({ ...base, balance: 25 }) === 'not_needed');
check('above the threshold does not', reloadDecision({ ...base, balance: 300 }) === 'not_needed');
check('off with no pack chosen', reloadDecision({ ...base, packCredits: null }) === 'off');
check('off with no saved customer', reloadDecision({ ...base, hasCustomer: false }) === 'off');

// One shortfall is one charge.
check('a charge started a moment ago blocks another', reloadDecision({ ...base, startedAt: ago(0.1) }) === 'in_flight');
check('and still does nine minutes on', reloadDecision({ ...base, startedAt: ago(9) }) === 'in_flight');
check('a claim older than ten minutes has lapsed', reloadDecision({ ...base, startedAt: ago(11) }) === 'charge');
check('a charge on its way blocks a render-sized top-up too', reloadDecision({ ...base, startedAt: ago(1), need: 42 }) === 'in_flight');

// A declined card is left alone for a while.
check('a decline an hour ago backs off', reloadDecision({ ...base, failedAt: ago(60) }) === 'backing_off');
check('a decline seven hours ago is tried again', reloadDecision({ ...base, failedAt: ago(7 * 60) }) === 'charge');
check('a decline outranks a claim', reloadDecision({ ...base, failedAt: ago(5), startedAt: ago(1) }) === 'backing_off');

// Before a debit the balance can't cover.
check('a render the balance covers needs nothing', reloadDecision({ ...base, balance: 50, need: 42 }) === 'not_needed');
check('a render it cannot cover charges, even above the threshold',
  reloadDecision({ ...base, balance: 30, need: 42 }) === 'charge');
check('exactly enough after one pack charges', reloadDecision({ ...base, balance: 10, need: 160 }) === 'charge');
check('one credit short after one pack charges nothing', reloadDecision({ ...base, balance: 10, need: 161 }) === 'not_enough');
check('a render far bigger than a pack charges nothing', reloadDecision({ ...base, balance: 0, need: 900 }) === 'not_enough');
check('a render-sized top-up ignores the threshold', reloadDecision({ ...base, balance: 5, threshold: 1, need: 42 }) === 'charge');
check('a render-sized top-up is off when auto top-up is off', reloadDecision({ ...base, packCredits: null, need: 42 }) === 'off');

console.log(
  fail === 0
    ? `\x1b[32m  ✔ auto top-up: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
