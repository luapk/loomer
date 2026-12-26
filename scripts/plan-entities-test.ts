/** Unit checks for reading and editing bible entries in a plan. */
import { planEntities, replaceEntityBody } from '../src/lib/plan-entities.js';
import { parseShotTable, splitPlan } from '../src/lib/writing-plan.js';
import { bibleMarkdownFromBoard, carriedEntityIds, bibleEntityIds } from '../src/lib/bible-carry.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const PLAN = [
  '# The Interrogation',
  '## Style lock\nHard light.',
  '## Continuity Bible',
  '### Characters',
  '#### CHAR-DON — The Don\n\n- **Age**: 62\n- **Wardrobe**: charcoal suit',
  '#### CHAR-KID\n\nA nervous man of 24.',
  '### Locations',
  '#### LOC-ROOM-NIGHT\n\nA bare concrete room.',
  '### Props',
  '#### `PROP-ROPE`\n\nCoarse hemp rope.',
  '## Shot list summary\n\n| # | Scale | Camera | Loc | Subject(s) | Direction | Function |\n|---|---|---|---|---|---|---|\n| 01 | WS | Static | LOC-ROOM-NIGHT | CHAR-DON | — | Open |',
  '## Followability audit\n\nFine.',
].join('\n\n');

// ── Reading ─────────────────────────────────────────────────────────────────
{
  const entities = planEntities(PLAN);
  check('finds every entry', entities.length === 4, String(entities.length));
  check('keeps document order', entities.map((e) => e.id).join() === 'CHAR-DON,CHAR-KID,LOC-ROOM-NIGHT,PROP-ROPE');
  check('classifies kinds', entities[0]?.kind === 'character' && entities[2]?.kind === 'location' && entities[3]?.kind === 'prop');
  check('body excludes the heading', entities[0]?.body.startsWith('- **Age**: 62') === true);
  check('body stops at the next entry', !entities[0]!.body.includes('CHAR-KID'));
  check('body stops at a subsection heading', !entities[1]!.body.includes('Locations'));
  check('last entry stops at the shot list', !entities[3]!.body.includes('Shot list'));
  check('backticked IDs are read', entities[3]?.id === 'PROP-ROPE');
  check('heading is preserved as written', entities[0]?.heading === '#### CHAR-DON — The Don');
}
{
  // H3 entity headings (some boards use them) work the same.
  const entities = planEntities('## Continuity Bible\n\n### CHAR-A\n\nOne.\n\n### CHAR-B\n\nTwo.');
  check('H3 entity headings are read', entities.length === 2 && entities[1]?.body === 'Two.');
  check('a plan with no bible has no entities', planEntities('# T\n\nNothing.').length === 0);
}

// ── Editing ─────────────────────────────────────────────────────────────────
{
  const edited = replaceEntityBody(PLAN, 'CHAR-KID', 'A nervous man of 31, with a split lip.');
  const entities = planEntities(edited);
  check('the edit lands', entities[1]?.body === 'A nervous man of 31, with a split lip.');
  check('other entries are untouched', entities[0]?.body === planEntities(PLAN)[0]?.body && entities[2]?.body === 'A bare concrete room.');
  check('heading is untouched', entities[1]?.heading === '#### CHAR-KID');
  check('the shot list survives the edit', parseShotTable(edited)?.length === 1);
  check('the audit survives the edit', splitPlan(edited).audit.includes('Fine.'));
  check('entity count is unchanged', entities.length === 4);
}
{
  check('an unknown ID changes nothing', replaceEntityBody(PLAN, 'CHAR-NOBODY', 'x') === PLAN);
  const twice = replaceEntityBody(replaceEntityBody(PLAN, 'CHAR-DON', 'First.'), 'CHAR-DON', 'Second.');
  check('repeated edits do not accumulate', planEntities(twice)[0]?.body === 'Second.');
  const same = replaceEntityBody(PLAN, 'PROP-ROPE', 'Coarse hemp rope.');
  check('re-saving the same text keeps the same entries', JSON.stringify(planEntities(same)) === JSON.stringify(planEntities(PLAN)));
  // Editing the last entry must not swallow what follows.
  const last = replaceEntityBody(PLAN, 'PROP-ROPE', 'Blue nylon rope.');
  check('editing the last entry keeps the shot list', last.includes('## Shot list summary') && planEntities(last)[3]?.body === 'Blue nylon rope.');
  // A heading typed into the body would start a new section.
  const sneaky = replaceEntityBody(PLAN, 'CHAR-KID', 'Text.\n\n## Shot list summary\n\noops');
  check('a heading typed into a body cannot open a new section', parseShotTable(sneaky)?.length === 1 && planEntities(sneaky).length === 4);
  check('the typed heading is kept as text', planEntities(sneaky)[1]?.body.includes('Shot list summary') === true);
}

// ── Carrying a bible between boards ─────────────────────────────────────────
{
  const board = {
    characters: [{ id: 'CHAR-DON', name: 'The Don', full_description: 'A heavy-set man of 62.' }],
    locations: [{ id: 'LOC-ROOM-NIGHT', name: 'Room', full_description: 'A bare concrete room.' }],
    props: [],
    shots: [],
  };
  const md = bibleMarkdownFromBoard(board);
  check('bible markdown lists entries under their sections', md?.includes('### Characters') === true && md.includes('#### CHAR-DON — The Don'));
  check('bible markdown carries descriptions verbatim', md?.includes('A heavy-set man of 62.') === true);
  check('empty sections are omitted', md?.includes('### Props') === false);
  check('carried markdown reads back as entities', planEntities(md ?? '').length === 2);
  check('an unparsed board yields no bible', bibleMarkdownFromBoard(null) === null);
  check('a board with an empty bible yields none', bibleMarkdownFromBoard({ characters: [], locations: [], props: [] }) === null);
  check('malformed JSON yields none', bibleMarkdownFromBoard({ characters: 'nope' }) === null);

  const next = { characters: [{ id: 'CHAR-DON', full_description: 'x' }, { id: 'CHAR-NEW', full_description: 'y' }], locations: [], props: [] };
  check('only shared IDs are carried', carriedEntityIds(board, next).join() === 'CHAR-DON');
  check('entity IDs are listed', bibleEntityIds(board).length === 2);
  check('nothing is carried from a broken source', carriedEntityIds(null, next).length === 0);
}

console.log(
  fail === 0
    ? `\x1b[32m  ✔ plan entities: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
