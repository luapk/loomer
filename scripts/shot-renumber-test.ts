/** Unit checks for keeping shot-number references true across renumbering. */
import {
  mapShotNumber,
  remapRange,
  remapStateTransitions,
  remapRegisters,
  remapShotMentions,
  remapBoardShotRefs,
} from '../src/lib/shot-renumber.js';
import { stateForShot } from '../src/lib/shot-state.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ── Single shot mapping ─────────────────────────────────────────────────────
check('insert shifts shots at the position', mapShotNumber(3, { kind: 'insert', position: 3 }) === 4);
check('insert leaves earlier shots', mapShotNumber(2, { kind: 'insert', position: 3 }) === 2);
check('delete removes the shot', mapShotNumber(3, { kind: 'delete', shotNumber: 3 }) === null);
check('delete pulls later shots down', mapShotNumber(4, { kind: 'delete', shotNumber: 3 }) === 3);
check('reorder forward moves the shot', mapShotNumber(2, { kind: 'reorder', from: 2, to: 5 }) === 5);
check('reorder forward pulls the gap down', mapShotNumber(5, { kind: 'reorder', from: 2, to: 5 }) === 4);
check('reorder backward pushes the gap up', mapShotNumber(2, { kind: 'reorder', from: 5, to: 2 }) === 3);
check('reorder leaves shots outside the move', mapShotNumber(6, { kind: 'reorder', from: 2, to: 5 }) === 6);

// ── Ranges ──────────────────────────────────────────────────────────────────
check('insert before a range shifts it', same(remapRange({ from: 5, to: 9 }, { kind: 'insert', position: 3 }, 14), [{ from: 6, to: 10 }]));
check('insert inside a range widens it', same(remapRange({ from: 5, to: 9 }, { kind: 'insert', position: 7 }, 14), [{ from: 5, to: 10 }]));
check('insert at the leading edge stays outside', same(remapRange({ from: 5, to: 9 }, { kind: 'insert', position: 5 }, 14), [{ from: 6, to: 10 }]));
check('insert just after a range leaves it', same(remapRange({ from: 5, to: 9 }, { kind: 'insert', position: 10 }, 14), [{ from: 5, to: 9 }]));
check('delete inside a range narrows it', same(remapRange({ from: 5, to: 9 }, { kind: 'delete', shotNumber: 6 }, 14), [{ from: 5, to: 8 }]));
check('deleting the only shot empties the range', remapRange({ from: 8, to: 8 }, { kind: 'delete', shotNumber: 8 }, 14).length === 0);
check('reorder out of a range splits nothing but shrinks it', same(remapRange({ from: 1, to: 4 }, { kind: 'reorder', from: 2, to: 8 }, 10), [{ from: 1, to: 3 }, { from: 8, to: 8 }]));
check('range running past the board is clamped', same(remapRange({ from: 10, to: 99 }, { kind: 'insert', position: 2 }, 14), [{ from: 11, to: 15 }]));

// ── State transitions ───────────────────────────────────────────────────────
const rope = 'Shots 01-09: binding both wrists. Shot 10: gone — the cut lands here. Shots 11-14: absent.';
const inserted = remapStateTransitions(rope, { kind: 'insert', position: 3 }, 14) ?? '';
check('insert keeps the padded numbering', inserted.startsWith('Shots 01-10: binding both wrists.'), inserted);
check('insert moves the hinge shot', inserted.includes('Shot 11: gone — the cut lands here.'), inserted);
check('state follows the shot after an insert', stateForShot(inserted, 11) === 'gone — the cut lands here', String(stateForShot(inserted, 11)));
check('shot before the hinge is still bound', stateForShot(inserted, 10) === 'binding both wrists');

const deleted = remapStateTransitions(rope, { kind: 'delete', shotNumber: 10 }, 14) ?? '';
check('deleting the hinge drops its segment', !deleted.includes('the cut lands here'), deleted);
check('deleting the hinge keeps the arcs either side', deleted.includes('Shots 01-09') && deleted.includes('Shots 10-13'), deleted);

const moved = remapStateTransitions('Shots 1-4: dry. Shots 5-8: soaked.', { kind: 'reorder', from: 2, to: 7 }, 8) ?? '';
check('a moved shot keeps its own state', stateForShot(moved, 7) === 'dry', moved);
check('shots it passed keep theirs', stateForShot(moved, 4) === 'soaked' && stateForShot(moved, 3) === 'dry', moved);

check('prose without ranges is untouched', remapStateTransitions('It gets wet.', { kind: 'insert', position: 1 }, 5) === 'It gets wet.');
check('null stays null', remapStateTransitions(null, { kind: 'insert', position: 1 }, 5) === null);
check('preamble survives', (remapStateTransitions('Hemp rope. Shots 2-3: tied.', { kind: 'insert', position: 1 }, 5) ?? '').startsWith('Hemp rope. Shots 3-4: tied.'));

// ── Registers ───────────────────────────────────────────────────────────────
const base = { look: null, colour_grade: 'cold', lighting_register: null, film_stock_feel: null, texture: null };
const registers = [
  { ...base, name: 'A — noir', from_shot: 1, to_shot: 9 },
  { ...base, name: 'B — warm', from_shot: 10, to_shot: 14 },
];
const regInsert = remapRegisters(registers, { kind: 'insert', position: 4 }, 14) ?? [];
check('register boundary moves with its shots', regInsert[0]?.to_shot === 10 && regInsert[1]?.from_shot === 11 && regInsert[1]?.to_shot === 15, JSON.stringify(regInsert));
const regDelete = remapRegisters([{ ...base, name: 'flash', from_shot: 6, to_shot: 6 }], { kind: 'delete', shotNumber: 6 }, 14) ?? [];
check('a register with no shots left is dropped', regDelete.length === 0);
check('absent registers stay absent', remapRegisters(undefined, { kind: 'insert', position: 1 }, 3) === undefined);

// ── Prose mentions ──────────────────────────────────────────────────────────
check('single mention follows its shot', remapShotMentions('30°+ from shot 04 around CHAR-LEO', { kind: 'insert', position: 2 }, 14) === '30°+ from shot 05 around CHAR-LEO');
check('range mention follows its shots', remapShotMentions('Withheld across shots 03-06.', { kind: 'delete', shotNumber: 1 }, 14) === 'Withheld across shots 02-05.');
check('mention of a deleted shot is flagged, not repointed', remapShotMentions('Rhymes with Shot 08.', { kind: 'delete', shotNumber: 8 }, 14) === 'Rhymes with Shot 08 (removed).');
check('numbers past the board are left alone', remapShotMentions('shot 40', { kind: 'insert', position: 1 }, 14) === 'shot 40');
check('non-shot numbers are left alone', remapShotMentions('35mm at f/4, 30° off axis', { kind: 'insert', position: 1 }, 14) === '35mm at f/4, 30° off axis');

// ── Whole board ─────────────────────────────────────────────────────────────
const board = {
  style_lock: { registers },
  props: [{ id: 'PROP-ROPE', name: 'Rope', state_transitions: rope }],
  shots: [{ shot_number: 5, grammar: { thirty_degree_check: 'From shot 04', cut_in: 'Hard cut from shot 04', cut_out: 'On motion' } }],
  audit: { withholdings: ['Face withheld until shot 09.'], visual_rhymes: [], flags_for_review: [] },
} as unknown as ParsedStoryboard;
const out = remapBoardShotRefs(board, { kind: 'insert', position: 2 }, 14);
check('board: prop transitions remapped', (out.props[0]?.state_transitions ?? '').includes('Shot 11: gone'));
check('board: registers remapped', out.style_lock.registers?.[1]?.from_shot === 11);
check('board: grammar prose remapped', out.shots[0]?.grammar.thirty_degree_check === 'From shot 05' && out.shots[0]?.grammar.cut_in === 'Hard cut from shot 05');
check('board: audit prose remapped', out.audit.withholdings[0] === 'Face withheld until shot 10.');
check('board: shot_number is left to the caller', out.shots[0]?.shot_number === 5);
check('board: input is not mutated', board.props[0]?.state_transitions === rope);

console.log(
  fail === 0
    ? `\x1b[32m  ✔ ${pass}/${pass + fail} shot renumber tests passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
