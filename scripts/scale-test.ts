/** Unit checks for shot sizes in words and real sizes in the frame prompt. */
import { sizeFromDescription, withComparisons, sizeOf, buildScaleBlock } from '../src/lib/scale-ledger.js';
import { framingOf, isTightFraming, ladderIndex } from '../src/lib/shot-size.js';
import { buildGrammarLine, buildShotPrompt } from '../src/lib/shot-prompt.js';
import { PropSchema } from '../src/schema/storyboard.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';
import { board, shotOf } from './wrong-midnight-fixture.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const orbClose = shotOf(6, 'ECU', 'The brass orb floats a hand-width above the chrome palm, blazing white.', { characters: [], persisting: [] });
const rioClose = shotOf(14, 'CU', 'Close on Rio, rain on her fringe, eyes tracking something screen-right.');

// ── Shot size in words ──────────────────────────────────────────────────────
check('sizes still land on the ladder', ladderIndex('WS (establishing)') === 1 && ladderIndex('Medium close-up') === 4 && ladderIndex('OTS') === -1);
check('MCU and tighter are tight', isTightFraming('MCU') && isTightFraming('ECU') && isTightFraming('Insert') && !isTightFraming('MS') && !isTightFraming('WS'));
check('an extreme close-up says the whole does not fit', /does not fit in frame/.test(framingOf('ECU')!.fills));
check('a wide gives no figure for a person to be drawn to', /larger part of the picture/.test(framingOf('WS')!.fills) && !/half/.test(framingOf('WS')!.fills));
check('an unknown size has no framing sentence', framingOf('OTS') === null && framingOf(undefined) === null);
const grammarLine = buildGrammarLine(orbClose.grammar);
check('the grammar leads with the framing in words', grammarLine.startsWith('FRAMING (authoritative): Extreme close-up.'), grammarLine.slice(0, 80));
check('and keeps the trade code alongside', grammarLine.includes('shot size Extreme close-up (ECU)'));
check('a size off the ladder is passed through as written', buildGrammarLine({ ...orbClose.grammar, scale: 'OTS' }).includes('shot size OTS') && !buildGrammarLine({ ...orbClose.grammar, scale: 'OTS' }).includes('FRAMING'));

// ── Real sizes ──────────────────────────────────────────────────────────────
check('a stated height is found', sizeFromDescription(board.locations[0]!.full_description, 'location')?.includes('20 metres tall') === true);
check('a comparison is found', /shoulder/.test(sizeFromDescription(board.characters[1]!.full_description, 'character') ?? ''));
check('a description with no size yields nothing', sizeFromDescription(board.characters[0]!.full_description, 'character') === null);
check('a lens is not a size', sizeFromDescription('Shot on a 35mm lens at f/2.') === null);
check('a missing description is not a crash', sizeFromDescription(undefined) === null);
check('number words count', sizeFromDescription('A tower twenty metres high.') !== null);
check('a bare field label is dropped', sizeFromDescription('DESCRIPTION: A matchstick, approximately 5cm long.') === 'A matchstick, approximately 5cm long.');

// What the real Bible entries held besides sizes.
check('where something sits is not how big it is',
  sizeFromDescription('It floats in the chrome palm, 20cm above the skin.') === null &&
  sizeFromDescription('Located on the right upper arm, 5cm below the shoulder seam.') === null);
check('a span from one end to the other is a size', sizeFromDescription('Approximately 20 metres from the base of the plinth to the fingertips.', 'location') !== null);
const rio = 'WARDROBE: Plain black cropped T-shirt, hem falling two inches above the navel. Black boots to just below the knee.';
check('a hem is not a height', sizeFromDescription(rio, 'character') === null, String(sizeFromDescription(rio, 'character')));
const keekeeoke = 'Chimpanzee. Comes to the Captain\'s shoulder, approximately 160cm standing. Patch: the letters S.C. approximately 3cm high. Hands slightly larger than a human hand.';
check('for a person only stature counts', sizeFromDescription(keekeeoke, 'character') === 'Comes to the Captain\'s shoulder, approximately 160cm standing.', String(sizeFromDescription(keekeeoke, 'character')));
const hand = 'PLINTH: Round, stepped, three shallow steps, each 40cm high. The scale is several storeys, approximately 20 metres from the base of the plinth to the fingertips. FINGERS: each 3 metres long. NAILS: 30cm across. RIVETS: 2cm wide.';
const handSize = sizeFromDescription(hand, 'location') ?? '';
check('the largest measurements win', handSize.includes('20 metres') && handSize.includes('3 metres long') && !handSize.includes('RIVETS') && !handSize.includes('NAILS'), handSize);
check('and stay in the order written', handSize.indexOf('40cm') < handSize.indexOf('20 metres'), handSize);

check('a large measurement gets a human yardstick where it stands',
  withComparisons('Approximately 20 metres from plinth to fingertips, lanterns at 8 metres.') ===
  'Approximately 20 metres (about 12 times the height of a standing adult) from plinth to fingertips, lanterns at 8 metres (about 5 times the height of a standing adult).');
check('storeys count', withComparisons('About 15 storeys up.').includes('about 26 times'));
check('small things are left as written', withComparisons('5cm long, 1cm thick, 2.5 metres across.') === '5cm long, 1cm thick, 2.5 metres across.');
check('a parser-written size is used as written', sizeOf({ name: 'x', full_description: '20 metres tall.', real_size: '20 m tall, twelve times a person' }) === '20 m tall, twelve times a person');
check('the schema accepts real_size and based_on', PropSchema.safeParse({ ...board.props[5], real_size: '20 m long', based_on: 'PROP-STORMCUNT-WIREFRAME' }).success);

const wideBlock = buildScaleBlock(board, shotOf(1, 'WS', 'The plaza in rain. The brass orb sits dark in the chrome palm.', { characters: [], persisting: ['PROP-BRASS-ORB', 'PROP-MATCH'] }));
check('the block is marked authoritative', wideBlock.startsWith('REAL SIZES (authoritative.'));
check('it states the hand against a person', wideBlock.includes('20 metres (about 12 times the height of a standing adult) tall'), wideBlock);
check('it states the orb', wideBlock.includes('- Brass orb: A polished brass sphere 2.5 metres across'));
check('it leaves out what is not in frame', !wideBlock.includes('Match'));
check('it says a reference carries no size', wideBlock.includes('says nothing about how big it is'));
const twoShot = buildScaleBlock(board, shotOf(10, 'MS', 'Atticus and Keekeeoke at the rail.', { characters: ['CHAR-KEEKEEOKE'], location: 'LOC-STREET' }));
check('a character\'s height reaches the frame', twoShot.includes('- Keekeeoke:') && twoShot.includes('160cm'));
check('a location\'s lens note does not', !twoShot.includes('35mm'), twoShot);
check('an excluded entity is left out', !buildScaleBlock(board, shotOf(10, 'MS', 'x', { characters: ['CHAR-KEEKEEOKE'] }), { excluded: ['CHAR-KEEKEEOKE', 'LOC-PLAZA-NIGHT'] }).includes('Keekeeoke'));
// The hand is its own Bible location, inside the plaza. A plaza frame that
// shows it needs its size, or it shrinks to a few metres again.
const withHand = {
  ...board,
  locations: [
    ...board.locations,
    { id: 'LOC-HAND', name: 'The chrome hand', full_description: 'Approximately 20 metres from the base of the plinth to the fingertips.', based_on: 'LOC-PLAZA-NIGHT' },
  ],
} as unknown as ParsedStoryboard;
const underHand = buildScaleBlock(withHand, shotOf(7, 'WS', 'Rio stands small under the chrome hand, waiting.'));
check('a place inside this one, named in the frame, brings its size', underHand.includes('- The chrome hand: Approximately 20 metres (about 12 times'), underHand);
check('it is not listed when the frame does not name it', !buildScaleBlock(withHand, shotOf(7, 'WS', 'Rio waits in the rain.')).includes('- The chrome hand:'));
const closeHand = buildScaleBlock(withHand, shotOf(20, 'MCU', 'Rio, the match in her right hand.', { location: 'LOC-STREET' }));
check('an unrelated place is not pulled into a close shot by a common word', !closeHand.includes('- The chrome hand:'), closeHand);
const farHand = buildScaleBlock(withHand, shotOf(12, 'WS', 'Two silhouettes at the rail; far below, the chrome hand rises from the plaza.', { location: 'LOC-STREET' }));
check('a wide that names another place gets its size too', farHand.includes('- The chrome hand:'), farHand);
check('the block only binds what is in the frame', /Where any of these is in the frame/.test(underHand));

check('nothing sized in frame, no block', buildScaleBlock({ ...board, locations: [] } as unknown as ParsedStoryboard, rioClose) === '');

// ── The prompt as sent ──────────────────────────────────────────────────────
const sent = buildShotPrompt({
  keyFramePrompt: 'The plaza in rain.', renderStyle: 'STYLE_REF',
  styleLock: { aspect_ratio: '16:9' } as ParsedStoryboard['style_lock'],
  grammar: orbClose.grammar, storyState: 'STORY STATE X', scale: wideBlock,
});
check('sizes come after the description and before story state', sent.indexOf('The plaza in rain.') < sent.indexOf('REAL SIZES') && sent.indexOf('REAL SIZES') < sent.indexOf('STORY STATE X'));

console.log(
  fail === 0
    ? `\x1b[32m  ✔ to scale: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
