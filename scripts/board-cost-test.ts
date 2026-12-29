/** Unit checks for pricing a render before it runs, and for the packs. */
import {
  stillsCost, framesCost, typicalBoardCost, boardsFrom, shortBy, nextRender, PARSE_CREDIT_COST,
  writingCost, shotsWritingCost, PLAN_CREDIT_COST, SHOT_WRITE_CREDIT_COST, TYPICAL_BOARD,
} from '../src/lib/board-cost.js';
import { SIGNUP_BONUS_CREDITS } from '../src/lib/credits.js';
import { creditsFor, DEFAULT_IMAGE_MODEL } from '../src/lib/image-models.js';
import { PACKS, packById, bonusCredits, pencePerCredit, suggestedPack } from '../src/lib/packs.js';
import { safeReturnPath } from '../src/lib/return-path.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

check('two stills for each element', stillsCost(8, 1) === 16 && stillsCost(8, 3) === 48);
check('one picture for each frame', framesCost(24, 1) === 24 && framesCost(24, 3) === 72);
check('planning a board is 2 credits and a shot is 1', PLAN_CREDIT_COST === 2 && SHOT_WRITE_CREDIT_COST === 1);
check('twelve shots cost twelve to write', shotsWritingCost(12) === 12);
check('a twelve-shot board costs fourteen to write, plan included', writingCost(12) === 14);
check('no shots, or fewer than none, cost nothing to write', shotsWritingCost(0) === 0 && shotsWritingCost(-3) === 0);
check('a board with no shots still costs its plan', writingCost(0) === PLAN_CREDIT_COST);
check('a 30-second board on the 1-credit model is 40', typicalBoardCost(1) === 40);
check('and 64 on the default 2-credit model', typicalBoardCost(2) === 64);
check('and 112 on the 4-credit model', typicalBoardCost(4) === writingCost(TYPICAL_BOARD.frames) + PARSE_CREDIT_COST + 96);
check('the quoted board is 30 seconds, 12 frames, 6 elements', TYPICAL_BOARD.seconds === 30 && TYPICAL_BOARD.frames === 12 && TYPICAL_BOARD.elements === 6);
check('its price includes writing and reading it', typicalBoardCost(0) === writingCost(12) + PARSE_CREDIT_COST);
{
  const board = typicalBoardCost(creditsFor(DEFAULT_IMAGE_MODEL));
  check('the welcome credits cover one such board on the default model', SIGNUP_BONUS_CREDITS >= board, `${SIGNUP_BONUS_CREDITS} < ${board}`);
  check('and not two', SIGNUP_BONUS_CREDITS < board * 2);
  check('with room to redo a few frames', SIGNUP_BONUS_CREDITS - board >= 3 * creditsFor(DEFAULT_IMAGE_MODEL));
}
check('150 credits is three 30-second boards at 1 credit', boardsFrom(150, 1) === 3);
check('and two at 2 credits, one at 4', boardsFrom(150, 2) === 2 && boardsFrom(150, 4) === 1);
check('850 credits is twenty-one at 1 credit and thirteen at 2', boardsFrom(850, 1) === 21 && boardsFrom(850, 2) === 13);
check('no credits is no boards', boardsFrom(0, 1) === 0 && boardsFrom(-5, 1) === 0);
check('short by the difference', shortBy(48, 30) === 18);
check('never short by a negative', shortBy(10, 30) === 0);

const base = { stillsMade: true, anyApproved: true, elements: 8, frames: 24, framesDone: 0, perImage: 2 };
const stills = nextRender({ ...base, stillsMade: false, anyApproved: false });
check('before stills, the next render is the stills', stills?.what === 'stills' && stills.count === 16 && stills.cost === 32);
check('with no elements there is nothing to price', nextRender({ ...base, stillsMade: false, elements: 0 }) === null);
check('stills made but none approved: nothing yet', nextRender({ ...base, anyApproved: false }) === null);
const all = nextRender(base);
check('then every frame', all?.what === 'frames' && all.count === 24 && all.cost === 48 && !all.again);
const rest = nextRender({ ...base, framesDone: 20 });
check('a part-finished board prices only what is left', rest?.count === 4 && rest.cost === 8 && !rest.again);
const again = nextRender({ ...base, framesDone: 24 });
check('a finished board prices every frame again', again?.count === 24 && again.cost === 48 && again.again === true);
check('no frames, nothing to price', nextRender({ ...base, frames: 0 }) === null);

check('three packs, cheapest first', PACKS.length === 3 && PACKS[0].pence < PACKS[1].pence && PACKS[1].pence < PACKS[2].pence);
check('pack ids are the ones stored on accounts', PACKS.map((p) => p.id).join() === 'small,medium,large');
check('a pack is found by id', packById('medium')?.credits === 400 && packById('nope') === null);
check('the smallest pack has no bonus', bonusCredits(PACKS[0]) === 0);
check('the middle pack gives 25 more', bonusCredits(PACKS[1]) === 25);
check('the largest gives 100 more', bonusCredits(PACKS[2]) === 100);
check('pence per credit falls with size',
  pencePerCredit(PACKS[0]) === 6.7 && pencePerCredit(PACKS[1]) === 6.3 && pencePerCredit(PACKS[2]) === 5.9);
check('with no shortfall the middle pack is suggested', suggestedPack().id === 'medium' && suggestedPack(0).id === 'medium');
check('a small shortfall is covered by the smallest pack', suggestedPack(18).id === 'small' && suggestedPack(150).id === 'small');
check('a bigger one by the next that covers it', suggestedPack(151).id === 'medium' && suggestedPack(401).id === 'large');
check('one no pack covers points at the largest', suggestedPack(5000).id === 'large');

check('checkout returns to a board', safeReturnPath('/storyboard/3f2a-91') === '/storyboard/3f2a-91');
check('and to the billing page', safeReturnPath('/billing') === '/billing' && safeReturnPath('/') === '/');
check('nothing given falls back to billing', safeReturnPath(undefined) === '/billing' && safeReturnPath('') === '/billing' && safeReturnPath(null) === '/billing');
check('another site is refused', safeReturnPath('https://evil.example/pay') === '/billing' && safeReturnPath('//evil.example') === '/billing');
check('so are a query, a fragment and odd characters',
  safeReturnPath('/billing?next=//evil') === '/billing' && safeReturnPath('/a#b') === '/billing'
  && safeReturnPath('/a\\b') === '/billing' && safeReturnPath('/a@evil.example') === '/billing' && safeReturnPath('/a b') === '/billing');
check('a doubled slash inside is refused', safeReturnPath('/a//b') === '/billing');
check('a path with no leading slash is refused', safeReturnPath('billing') === '/billing');
check('an overlong path is refused', safeReturnPath('/' + 'a'.repeat(300)) === '/billing');

console.log(
  fail === 0
    ? `\x1b[32m  ✔ board cost and packs: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
