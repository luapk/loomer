/** Unit checks for proportions, things seen only as a reflection, and size notes from the editor. */
import { buildProportions, buildScaleBlock, fractionOf, metresOf } from '../src/lib/scale-ledger.js';
import { indirectView, seenIndirectly } from '../src/lib/seen-indirectly.js';
import { attachedReferences, computeFrameInputs, staleReasons } from '../src/lib/frame-inputs.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';
import { board, shotOf } from './wrong-midnight-fixture.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const prop = (id: string) => board.props.find((p) => p.id === id)!;
const place = (id: string) => board.locations.find((l) => l.id === id)!;
const person = (id: string) => board.characters.find((c) => c.id === id)!;
const refUrl = (id: string) => `https://blob.test/${id}.png`;

// ── One number for how big a thing is ──────────────────────────────────────
check('a prop takes its largest measurement', metresOf(prop('PROP-BRASS-ORB'), 'prop') === 2.5);
check('a prop with no measurement has none', metresOf(prop('PROP-SC-PATCH'), 'prop') === null);
check('a person with a stated height uses it', metresOf(person('CHAR-KEEKEEOKE'), 'character') === 1.6);
check('a person with none is an adult', metresOf(person('CHAR-RIO'), 'character') === 1.7);
check('a lens is not the size of a place', metresOf(place('LOC-STREET'), 'location') === null);
check('a labelled part is not the size of the place',
  metresOf({ name: 'Plaza', full_description: 'LANTERNS: Strings of lanterns at approximately 8 metres high.\nSKY GAP: Approximately 40 metres wide.' }, 'location') === null);
check('nor is how high up it is',
  metresOf({ name: 'Balcony', full_description: 'PLACE: High above the plaza, approximately 15 storeys.' }, 'location') === null);
check('an unlabelled sentence about the thing is',
  metresOf({ name: 'Hand', full_description: 'CHROME HAND: A forearm and hand in chrome. The scale is several storeys, approximately 20 metres from plinth to fingertips.' }, 'location') === 20);
check('a stated real size wins', metresOf({ name: 'Hand', full_description: 'About 3 metres.', real_size: '20 m tall' }, 'location') === 20);

// ── Fractions in words ─────────────────────────────────────────────────────
check('twelve times smaller is a twelfth', fractionOf(20 / 1.7) === 'about one twelfth the size of');
check('eight times smaller is an eighth', fractionOf(8) === 'about one eighth the size of');
check('twice is half', fractionOf(2) === 'about half the size of');
check('near enough is the same size', fractionOf(1.1) === 'about the same size as');
check('past twelve it is written as a fraction', fractionOf(30) === 'about 1/30 the size of');
check('past sixty it is tiny', fractionOf(2000) === 'tiny against (about 1/2000 of)');

// ── The ladder ─────────────────────────────────────────────────────────────
const ladder = buildProportions([
  { name: 'Rio Novak', metres: 1.7, person: true },
  { name: 'The chrome hand', metres: 20, person: false, near: true },
  { name: 'Brass orb', metres: 2.5, person: false },
], 'wide');
check('the largest thing leads', /^PROPORTIONS[^\n]+\n- The chrome hand: about 20 m\. The largest thing here\./.test(ladder), ladder.slice(0, 200));
check('each other thing is a fraction of it', ladder.includes('- Brass orb: about 2.5 m, about one eighth the size of The chrome hand.'));
check('a person is said to stand', ladder.includes('- Rio Novak: stands about 1.7 m, about one twelfth the size of The chrome hand.'));
check('and is told apart from her reference picture', ladder.includes('shows who they are, not how large they appear'));
check('a wide shot is framed for the giant', ladder.includes('frame for The chrome hand and let Rio Novak be as small'));
check('a closer shot is not', !buildProportions([{ name: 'Rio', metres: 1.7, person: true }, { name: 'Hand', metres: 20, person: false, near: true }]).includes('frame for'));
check('nor a wide shot of a landmark seen from elsewhere',
  !buildProportions([{ name: 'Atticus', metres: 1.7, person: true }, { name: 'Hand', metres: 20, person: false, near: false }], 'wide').includes('frame for'));
check('people among ordinary things get no ladder',
  buildProportions([{ name: 'Rio', metres: 1.7, person: true }, { name: 'Match', metres: 0.05, person: false }]) === '');
check('nor does one thing alone', buildProportions([{ name: 'Ship', metres: 20, person: false }]) === '');
check('centimetres are written as centimetres', buildProportions([{ name: 'Hand', metres: 20, person: false }, { name: 'Fuse', metres: 0.01, person: false }]).includes('about 1 cm, tiny against'));

// ── In a frame ─────────────────────────────────────────────────────────────
const waiting = shotOf(7, 'WS', 'Rio stands small at the foot of the chrome hand. In its palm the brass orb floats, dark.', { persisting: ['PROP-BRASS-ORB'] });
const waitingBlock = buildScaleBlock(board, waiting);
check('a wide frame with a person and an orb gets a ladder', waitingBlock.includes('PROPORTIONS IN THIS FRAME'), waitingBlock);
check('the real sizes are still listed', waitingBlock.startsWith('REAL SIZES'));

const under = shotOf(21, 'WS', 'From behind Rio, small on the wet street. The solid ship hangs above her, the beam waiting.', {
  location: 'LOC-STREET', introduced: ['PROP-STORMCUNT-SOLID'],
});
const solidOnly = { ...board, props: board.props.map((p) => (p.id === 'PROP-STORMCUNT-SOLID' ? { ...p, full_description: 'Same ship as PROP-STORMCUNT-WIREFRAME, now solid. Gloss black hull.' } : p)) } as ParsedStoryboard;
const underBlock = buildScaleBlock(solidOnly, under);
check('a state with no size of its own takes its twin’s', underBlock.includes('The same size as The Stormcunt (wireframe)'), underBlock);
check('and stands on the ladder at that size', underBlock.includes('- The Stormcunt (solid): about 20 m. The largest thing here.'));
check('with the person a twelfth of it', underBlock.includes('Rio Novak: stands about 1.7 m, about one twelfth'));

const two = shotOf(12, 'WS', 'Atticus and Keekeeoke at the rail, backs to camera.', { characters: ['CHAR-RIO', 'CHAR-KEEKEEOKE'], location: 'LOC-STREET' });
check('two people in frame are told their heights hold', buildScaleBlock(board, two).includes('holds in every frame, wide shots and back views included'));

// ── Seen only as a reflection ──────────────────────────────────────────────
const wire = prop('PROP-STORMCUNT-WIREFRAME');
const puddle =
  'Extreme close-up of a puddle on black paving. Among the amber lantern reflections, very faint, is the upside-down outline of a ship. ' +
  'The ship-reflection is ghostly, broken by a raindrop. At the top edge, the toes of two boots.';
const view = indirectView(wire, puddle);
check('a ship named only as a reflection is seen indirectly', view?.how === 'reflection', JSON.stringify(view));
check('and the description’s faintness is kept', view?.faint === true);
check('a thing in frame with its own reflection is in frame',
  indirectView(prop('PROP-BRASS-ORB'), 'The brass orb floats above the wet paving, its reflection doubled below.') === null);
check('a thing named once plainly is in frame',
  indirectView(wire, 'The reflection of the ship trembles in the puddle. Above, the ship itself hangs in the gap.') === null);
check('"the reflection of" binds it', indirectView(wire, 'In the window, the reflection of the wireframe ship.')?.how === 'reflection');
check('"appears only as a reflection" binds it', indirectView(wire, 'The ship appears only as a reflection in the glass.')?.faint === false);
check('a shadow counts', indirectView(wire, 'Across the paving falls the shadow of the ship.')?.how === 'shadow');
check('a thing never named is not indirect', indirectView(wire, 'Rio waits in the rain.') === null);
check('reflections of other things do not make it indirect',
  indirectView(prop('PROP-BRASS-ORB'), 'Lantern reflections ripple on the paving. The brass orb floats, dark.') === null);

const plant = shotOf(8, 'ECU', puddle, { introduced: ['PROP-STORMCUNT-WIREFRAME'] });
check('the frame knows it', Object.keys(seenIndirectly(board, ['PROP-STORMCUNT-WIREFRAME', 'PROP-MATCH'], puddle)).join() === 'PROP-STORMCUNT-WIREFRAME');
const plantRefs = attachedReferences({ parsed: board, shot: plant, refUrl, model: 'gemini-2.5-flash-image' }).map((r) => r.id);
check('a faint reflection is not given its picture', !plantRefs.includes('PROP-STORMCUNT-WIREFRAME'), plantRefs.join());
const plantBlock = buildScaleBlock(board, plant);
check('it is not sized as an object', !plantBlock.includes('- The Stormcunt (wireframe):'), plantBlock);
check('a close-up does not lecture about giants', !plantBlock.includes('far smaller than'));
check('the frame is told it is a reflection only', plantBlock.includes('The Stormcunt (wireframe) is NOT in this frame as an object'));
check('and to keep it faint', plantBlock.includes('Keep it faint'));
const mirror = shotOf(9, 'MS', 'In the shop window, the reflection of the wireframe ship, sharp and bright.', { introduced: ['PROP-STORMCUNT-WIREFRAME'], location: 'LOC-STREET' });
check('a reflection that is not faint keeps its picture',
  attachedReferences({ parsed: board, shot: mirror, refUrl, model: 'gemini-2.5-flash-image' }).some((r) => r.id === 'PROP-STORMCUNT-WIREFRAME'));

// ── Size notes from the editor ─────────────────────────────────────────────
const noted = { ...waiting, continuity: { ...waiting.continuity, size_in_frame: [
  { entity_id: 'LOC-PLAZA-NIGHT', size: 'much_bigger' }, { entity_id: 'CHAR-RIO', size: 'smaller' }, { entity_id: 'PROP-GONE', size: 'bigger' },
] } } as ParsedStoryboard['shots'][number];
const notedBlock = buildScaleBlock(board, noted);
check('a size note reaches the frame', notedBlock.includes('SIZE NOTES FROM THE DIRECTOR'));
check('bigger is said as bigger', notedBlock.includes('Draw The plaza far bigger in this frame'));
check('smaller as smaller', notedBlock.includes('Draw Rio Novak clearly smaller in this frame'));
check('a note for something not on the board is dropped', !notedBlock.includes('PROP-GONE'));
check('a note comes last, where it wins', notedBlock.trimEnd().endsWith('about half the size it would otherwise be.'));
check('a frame with no note has no notes block', !waitingBlock.includes('SIZE NOTES'));

const styleLock = {
  look: 'Cinematic photoreal', dp_reference: null, lens_default: '35mm', colour_grade: 'Deep blacks',
  film_stock_feel: null, lighting_register: 'Motivated practicals', texture: null,
  negative_style: 'No HDR', aspect_ratio: '16:9', raw_block: '',
};
const styled = { ...board, style_lock: styleLock } as ParsedStoryboard;
const ctx = { parsed: styled, refUrl, renderStyle: 'PHOTOREAL', styleKey: null, model: 'gemini-2.5-flash-image' };
const before = computeFrameInputs({ ...ctx, shot: waiting });
const after = computeFrameInputs({ ...ctx, shot: noted });
check('a size note makes the frame out of date', staleReasons(before, after).some((r) => r.kind === 'prompt'));
check('a frame rendered under the earlier wording is not flagged', staleReasons({ ...before, rule: 2, prompt: 'old' }, before).length === 0);

console.log(
  fail === 0
    ? `\x1b[32m  ✔ proportions: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
