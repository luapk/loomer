/** Unit checks for choosing a scene's master frame. */
import { pickSceneMaster, renderOrder, masterFor, usesSceneMaster } from '../src/lib/scene-master.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

type Shot = ParsedStoryboard['shots'][number];
const shot = (n: number, scale: string, location = 'A') =>
  ({ shot_number: n, grammar: { scale }, continuity: { location_id: location, characters: [] } }) as unknown as Shot;
const numbers = (shots: Shot[]) => shots.map((s) => s.shot_number).join();

check('the widest shot is the master', pickSceneMaster([shot(1, 'CU'), shot(2, 'WS'), shot(3, 'MS')])?.shot_number === 2);
check('an extreme wide beats a wide', pickSceneMaster([shot(1, 'WS'), shot(2, 'EWS')])?.shot_number === 2);
check('the earliest of equals wins', pickSceneMaster([shot(1, 'MS'), shot(2, 'WS'), shot(3, 'WS')])?.shot_number === 2);
check('a medium wide will do', pickSceneMaster([shot(1, 'MCU'), shot(2, 'MWS')])?.shot_number === 2);
check('worded sizes are read', pickSceneMaster([shot(1, 'Close-up'), shot(2, 'Wide establishing shot')])?.shot_number === 2);
check('a scene of mediums and close-ups has no master', pickSceneMaster([shot(1, 'MS'), shot(2, 'CU'), shot(3, 'MCU')]) === null);
check('an over-the-shoulder is not a master', pickSceneMaster([shot(1, 'OTS'), shot(2, 'POV')]) === null);
check('a one-shot scene has no master', pickSceneMaster([shot(1, 'WS')]) === null);
check('an empty scene has no master', pickSceneMaster([]) === null);

check('the master is rendered first', numbers(renderOrder([shot(1, 'CU'), shot(2, 'MS'), shot(3, 'WS')])) === '3,1,2');
check('the rest keep their order', numbers(renderOrder([shot(4, 'CU'), shot(5, 'WS'), shot(6, 'MS'), shot(7, 'CU')])) === '5,4,6,7');
check('a scene that opens wide is unchanged', numbers(renderOrder([shot(1, 'WS'), shot(2, 'MS')])) === '1,2');
check('no master, no reordering', numbers(renderOrder([shot(1, 'MS'), shot(2, 'CU')])) === '1,2');
check('nothing is dropped or doubled', renderOrder([shot(1, 'CU'), shot(2, 'WS'), shot(3, 'WS')]).length === 3);

{
  const board = [shot(1, 'WS', 'A'), shot(2, 'CU', 'A'), shot(3, 'CU', 'B'), shot(4, 'MS', 'A'), shot(5, 'WS', 'A')];
  check('a shot gets its own scene’s master', masterFor(board, 2)?.shot_number === 1);
  check('the master has no master', masterFor(board, 1) === null);
  check('a one-shot scene gets none', masterFor(board, 3) === null);
  check('a later scene in the same place has its own', masterFor(board, 4)?.shot_number === 5);
  check('an unknown shot gets none', masterFor(board, 99) === null);
}

check('only photoreal uses a master', usesSceneMaster('PHOTOREAL', true) && !usesSceneMaster('WATERCOLOUR_SKETCH', true) && !usesSceneMaster('STYLE_REF', true));
check('and only when switched on', !usesSceneMaster('PHOTOREAL', false));

console.log(
  fail === 0
    ? `\x1b[32m  ✔ scene master: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
