/** Unit checks for making frame edits stick. */
import {
  ladderIndex, grammarAfterKeeping, promptAfterKeeping, variationIdsForPrompts, findVariation,
  castOf, applyCast, sameCast, cutNotes,
} from '../src/lib/frame-edit.js';
import { ShotContinuitySchema, type ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

type Shot = ParsedStoryboard['shots'][number];

function shot(n: number, over: { grammar?: Partial<Shot['grammar']>; continuity?: Partial<Shot['continuity']> } = {}): Shot {
  return {
    shot_number: n,
    descriptor: `Shot ${n}`,
    function: 'Test',
    grammar: {
      scale: 'MS', angle: 'Eye-level', triangle_position: 'External', camera_move: 'Static',
      lens: '35mm at f/2.8', line_of_interest: 'Left to right', screen_direction: '→',
      thirty_degree_check: 'N/A', cut_in: 'Hard cut', cut_out: 'Hard cut',
      ...over.grammar,
    },
    continuity: {
      characters: ['CHAR-MAN'], location_id: 'LOC-GYM-DAY', props_persisting: [], props_introduced: [],
      light_direction: 'Left', time_of_day: 'Day',
      ...over.continuity,
    },
    action_beat: 'x', dialogue_vo: null, sound_design: { sfx: null, ambient: null, music: null },
    key_frame_prompt: 'A man lifts a weight.',
  } as Shot;
}

const BIBLE = {
  characters: [
    { id: 'CHAR-MAN', name: 'The Man' },
    { id: 'CHAR-HEADBAND', name: 'Headband Man' },
    { id: 'CHAR-VO', name: 'Narrator (voice-over)' },
  ],
  props: [{ id: 'PROP-BRUSH', name: 'Brush' }, { id: 'PROP-BAG', name: 'Wash bag' }],
} as unknown as Pick<ParsedStoryboard, 'characters' | 'props'>;

// ── Shot sizes ──────────────────────────────────────────────────────────────
check('reads abbreviations', ladderIndex('MS') === 3 && ladderIndex('ECU') === 6 && ladderIndex('EWS') === 0);
check('reads words', ladderIndex('Medium close-up') === 4 && ladderIndex('Wide shot') === 1 && ladderIndex('Extreme close-up') === 6);
check('reads decorated scales', ladderIndex('MCU (single)') === 4 && ladderIndex('CU on hands') === 5);
check('medium wide is not medium', ladderIndex('MWS') === 2 && ladderIndex('Medium wide') === 2);
check('OTS and POV are off the ladder', ladderIndex('OTS') === -1 && ladderIndex('POV') === -1);

// ── Keeping a variation: grammar ────────────────────────────────────────────
{
  const g = shot(1).grammar;
  const tighter = grammarAfterKeeping(g, ['tighter']);
  check('tighter moves one size in', tighter.grammar.scale === 'MCU');
  check('and says so', tighter.changes.join() === 'Shot size: MS → MCU', tighter.changes.join());
  check('wider moves one size out', grammarAfterKeeping(g, ['wider']).grammar.scale === 'MWS');
  check('the ladder has ends', grammarAfterKeeping({ ...g, scale: 'ECU' }, ['tighter']).grammar.scale === 'ECU');
  check('an end produces no change line', grammarAfterKeeping({ ...g, scale: 'ECU' }, ['tighter']).changes.length === 0);
  check('low angle is recorded', grammarAfterKeeping(g, ['low']).grammar.angle === 'Low angle');
  const both = grammarAfterKeeping(g, ['tighter', 'low']);
  check('two camera variations both land', both.grammar.scale === 'MCU' && both.grammar.angle === 'Low angle' && both.changes.length === 2);
  const ots = grammarAfterKeeping(g, ['ots']);
  check('over-the-shoulder sets size and position', ots.grammar.scale === 'OTS' && /over-the-shoulder/.test(ots.grammar.triangle_position));
  check('dutch adds to the angle rather than replacing it', grammarAfterKeeping({ ...g, angle: 'Low angle' }, ['dutch']).grammar.angle === 'Low angle, Dutch tilt');
  check('dutch twice is dutch once', grammarAfterKeeping({ ...g, angle: 'Low angle, Dutch tilt' }, ['dutch']).changes.length === 0);
  const light = grammarAfterKeeping(g, ['noir', 'fear']);
  check('lighting and expression leave the grammar alone', light.changes.length === 0 && light.grammar.scale === 'MS');
  check('an unknown id changes nothing', grammarAfterKeeping(g, ['nonsense']).changes.length === 0);
  check('the input grammar is not mutated', g.scale === 'MS' && g.angle === 'Eye-level');
  check('untouched fields survive', both.grammar.line_of_interest === 'Left to right' && both.grammar.screen_direction === '→');
}

// ── Keeping a variation: prompt ─────────────────────────────────────────────
{
  const low = findVariation('low')!;
  const high = findVariation('high')!;
  const noir = findVariation('noir')!;
  const base = 'A man lifts a weight.\n\nHe is concentrating.';
  const one = promptAfterKeeping(base, ['low']);
  check('the original prompt is kept', one.startsWith(base));
  check('the direction is appended', one.endsWith(`Direction: ${low.prompt}`));
  check('keeping the same thing twice changes nothing', promptAfterKeeping(one, ['low']) === one);
  const swapped = promptAfterKeeping(one, ['high']);
  check('a new angle replaces the old angle', swapped.includes(high.prompt) && !swapped.includes(low.prompt));
  const added = promptAfterKeeping(one, ['noir']);
  check('a different group is added alongside', added.includes(low.prompt) && added.includes(noir.prompt));
  check('there is only ever one direction paragraph', added.split('Direction: ').length === 2 && swapped.split('Direction: ').length === 2);
  check('nothing to keep leaves the prompt alone', promptAfterKeeping(base, []) === base && promptAfterKeeping(base, ['nope']) === base);
  check('prompts map back to ids', variationIdsForPrompts([low.prompt, 'made up', noir.prompt]).join() === 'low,noir');
}

// ── Cast ────────────────────────────────────────────────────────────────────
{
  const s = shot(4, { continuity: { characters: ['CHAR-MAN', 'CHAR-VO'], props_introduced: ['PROP-BAG'] } });
  const now = castOf(BIBLE, s);
  check('a voice-over is not in the cast', now.characters.join() === 'CHAR-MAN');
  check('every prop is in frame until left out', now.props.join() === 'PROP-BRUSH,PROP-BAG');
  check('exclusions are honoured', castOf(BIBLE, s, ['PROP-BRUSH']).props.join() === 'PROP-BAG');

  const added = applyCast(BIBLE, s, { characters: ['CHAR-MAN', 'CHAR-HEADBAND'], props: ['PROP-BAG'] });
  check('a character can be added', added.continuity.characters.includes('CHAR-HEADBAND'));
  check('the voice-over stays in the shot', added.continuity.characters.includes('CHAR-VO'));
  check('existing order is kept', added.continuity.characters[0] === 'CHAR-MAN');
  check('a prop left out is an exclusion', added.excluded.join() === 'PROP-BRUSH');
  check('an introduced prop stays introduced', added.continuity.props_introduced.join() === 'PROP-BAG');
  check('the result is still a valid continuity', ShotContinuitySchema.safeParse(added.continuity).success);

  const removed = applyCast(BIBLE, s, { characters: [], props: [] });
  check('a character can be removed', !removed.continuity.characters.includes('CHAR-MAN'));
  check('removing everyone still keeps the voice-over', removed.continuity.characters.join() === 'CHAR-VO');
  check('removing a prop takes it out of the continuity lists', removed.continuity.props_introduced.length === 0);
  check('all props excluded', removed.excluded.length === 2);

  check('an unknown character is ignored', !applyCast(BIBLE, s, { characters: ['CHAR-GHOST'], props: [] }).continuity.characters.includes('CHAR-GHOST'));
  check('a voice-over cannot be added to the frame', castOf(BIBLE, { ...s, continuity: applyCast(BIBLE, s, { characters: ['CHAR-VO'], props: [] }).continuity }).characters.length === 0);

  const positioned = shot(5, { continuity: {
    characters: ['CHAR-MAN', 'CHAR-HEADBAND'],
    screen_positions: [{ entity_id: 'CHAR-MAN', position: 'frame-left' }, { entity_id: 'CHAR-HEADBAND', position: 'frame-right' }],
  } });
  const solo = applyCast(BIBLE, positioned, { characters: ['CHAR-MAN'], props: [] });
  check('a removed character loses their screen position', solo.continuity.screen_positions?.length === 1 && solo.continuity.screen_positions[0]?.entity_id === 'CHAR-MAN');
  check('a shot with no positions gains none', !('screen_positions' in applyCast(BIBLE, s, now).continuity) || applyCast(BIBLE, s, now).continuity.screen_positions === undefined);

  const roundTrip = applyCast(BIBLE, s, now);
  check('re-saving the current cast changes nothing', JSON.stringify(roundTrip.continuity) === JSON.stringify(s.continuity) && roundTrip.excluded.length === 0);
  check('casts compare without regard to order', sameCast({ characters: ['A', 'B'], props: [] }, { characters: ['B', 'A'], props: [] }));
  check('different casts differ', !sameCast({ characters: ['A'], props: [] }, { characters: ['A'], props: ['P'] }));
}

// ── Cuts ────────────────────────────────────────────────────────────────────
{
  const same = [shot(1), shot(2), shot(3, { grammar: { scale: 'CU' } })];
  const notes = cutNotes(same, 2);
  check('identical neighbouring set-ups are a jump', notes.some((n) => n.kind === 'jump' && n.with === 1));
  check('a change of size clears it', !notes.some((n) => n.with === 3));
  check('the note names the other shot', notes[0]?.text.includes('shot 01') === true);

  check('a different angle clears it', cutNotes([shot(1), shot(2, { grammar: { angle: 'Low angle' } })], 2).length === 0);
  check('a different location is not a cut to check', cutNotes([shot(1), shot(2, { continuity: { location_id: 'LOC-CAFE-MORNING' } })], 2).length === 0);
  check('a different subject is not a jump', cutNotes([shot(1), shot(2, { continuity: { characters: ['CHAR-HEADBAND'] } })], 2).length === 0);
  check('a single and a two-shot are not a jump', cutNotes([shot(1), shot(2, { continuity: { characters: ['CHAR-MAN', 'CHAR-HEADBAND'] } })], 2).every((n) => n.kind !== 'jump'));
  check('sizes written differently still match', cutNotes([shot(1, { grammar: { scale: 'Medium shot' } }), shot(2)], 2).some((n) => n.kind === 'jump'));
  check('off-ladder sizes are never called a jump', cutNotes([shot(1, { grammar: { scale: 'OTS' } }), shot(2, { grammar: { scale: 'OTS' } })], 2).length === 0);

  const flipped = cutNotes([shot(1), shot(2, { grammar: { scale: 'CU', screen_direction: '←' } })], 2);
  check('a reversed screen direction is noted', flipped.length === 1 && flipped[0]?.kind === 'direction');
  check('a neutral direction is not a reversal', cutNotes([shot(1), shot(2, { grammar: { scale: 'CU', screen_direction: 'Neutral' } })], 2).length === 0);
  check('a position is not a direction', cutNotes([shot(1), shot(2, { grammar: { scale: 'CU', screen_direction: 'Man frame-left, looking screen-right' } })], 2).length === 0);
  check('both directions in one shot is not a direction', cutNotes([shot(1), shot(2, { grammar: { scale: 'CU', screen_direction: '→ then ←' } })], 2).length === 0);
  check('notes carry a short form for the card', flipped[0]?.short === 'Screen direction flips against shot 01');
  check('worded directions are read', cutNotes([shot(1, { grammar: { screen_direction: 'Left-to-right' } }), shot(2, { grammar: { scale: 'CU', screen_direction: 'Right to left' } })], 2).length === 1);

  check('first and last shots have one neighbour', cutNotes(same, 1).every((n) => n.with === 2));
  check('an unknown shot has no notes', cutNotes(same, 9).length === 0);
  check('order in the array does not matter', cutNotes([shot(2), shot(1)], 2).some((n) => n.with === 1));

  // The edit this exists for: tighten shot 2 until it matches shot 3.
  const before = [shot(1, { grammar: { scale: 'WS' } }), shot(2), shot(3, { grammar: { scale: 'MCU' } })];
  check('the board starts clean', cutNotes(before, 2).length === 0);
  const edited = before.map((s) => (s.shot_number === 2 ? { ...s, grammar: grammarAfterKeeping(s.grammar, ['tighter']).grammar } : s));
  check('keeping "tighter" surfaces the clash it creates', cutNotes(edited, 2).some((n) => n.kind === 'jump' && n.with === 3));
}

console.log(
  fail === 0
    ? `\x1b[32m  ✔ frame edit: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
