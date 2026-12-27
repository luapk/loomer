/** Unit checks for which props a frame shows and which stills it is given. */
import { propsInFrame } from '../src/lib/props-in-frame.js';
import { attachedReferences } from '../src/lib/frame-inputs.js';
import { ShotContinuitySchema } from '../src/schema/storyboard.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';
import { board, shotOf, everything } from './wrong-midnight-fixture.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

// ── What a frame shows ──────────────────────────────────────────────────────
const rioClose = shotOf(14, 'CU', 'Close on Rio, rain on her fringe, eyes tracking something screen-right.', { persisting: everything });
check('a close-up of a face carries no props at all', propsInFrame(board, rioClose).length === 0, propsInFrame(board, rioClose).join());

const rioSmile = shotOf(20, 'MCU', 'Rio in cyan light. The spent match is below frame. A small smile.', { persisting: everything });
check('"below frame" keeps the match out', !propsInFrame(board, rioSmile).includes('PROP-MATCH'), propsInFrame(board, rioSmile).join());

const orbClose = shotOf(6, 'ECU', 'The brass orb floats a hand-width above the chrome palm, blazing white.', { characters: [], persisting: everything });
check('the orb is in its own close-up, alone', propsInFrame(board, orbClose).join() === 'PROP-BRASS-ORB', propsInFrame(board, orbClose).join());

const fuseClose = shotOf(3, 'ECU', 'The fuse catches. A bead of orange fire crawls along the cord.', { persisting: ['PROP-MATCH', 'PROP-FUSE', 'PROP-BRASS-ORB'] });
check('a carried prop is matched on one distinctive word', propsInFrame(board, fuseClose).join() === 'PROP-FUSE', propsInFrame(board, fuseClose).join());

const street = shotOf(19, 'WS', 'The ship goes solid above the street, gloss black, lights coming on.', { characters: [], location: 'LOC-STREET', introduced: ['PROP-STORMCUNT-SOLID'], persisting: ['PROP-STORMCUNT-WIREFRAME', 'PROP-BRASS-ORB'] });
check('a prop introduced in the shot is in frame', propsInFrame(board, street).includes('PROP-STORMCUNT-SOLID'));
check('the earlier state of the same thing is not', !propsInFrame(board, street).includes('PROP-STORMCUNT-WIREFRAME'), propsInFrame(board, street).join());
check('nor is an orb in another place', !propsInFrame(board, street).includes('PROP-BRASS-ORB'));

const unlisted = shotOf(8, 'CU', 'Her boots at the edge of a puddle. The brass orb is not mentioned by the continuity line.', { persisting: [] });
check('an unlisted prop needs every word of its ID', propsInFrame(board, unlisted).join() === 'PROP-BRASS-ORB');
check('one shared word is not enough for an unlisted prop',
  propsInFrame(board, shotOf(8, 'CU', 'A brass lantern swings.', { persisting: [] })).length === 0);

const rioWide = shotOf(7, 'WS', 'Rio stands small under the hand, waiting. Nothing happens.', { persisting: ['PROP-MATCH'] });
check('held in her hand and wide enough to see: in frame', propsInFrame(board, rioWide).join() === 'PROP-MATCH', propsInFrame(board, rioWide).join());
check('the same prop in a close-up is not assumed', propsInFrame(board, { ...rioWide, grammar: { ...rioWide.grammar, scale: 'MCU' } }).length === 0);

const recorded = shotOf(7, 'WS', 'Rio stands small under the hand.', { persisting: everything, inFrame: ['PROP-BRASS-ORB'] });
check('a recorded list wins over any reading of the words', propsInFrame(board, recorded).join() === 'PROP-BRASS-ORB');
check('an empty recorded list means none', propsInFrame(board, shotOf(7, 'WS', 'The brass orb glows.', { persisting: everything, inFrame: [] })).length === 0);
const glow = shotOf(14, 'CU', 'Close on Rio. Behind her, out of focus, a warm gold glow from the now-blazing brass orb.', { persisting: ['PROP-BRASS-ORB'] });
check('in a close-up, a prop named only as a light source is not in view', propsInFrame(board, glow).length === 0, propsInFrame(board, glow).join());
check('in a wide, the same words leave it in view', propsInFrame(board, { ...glow, grammar: { ...glow.grammar, scale: 'WS' } }).includes('PROP-BRASS-ORB'));
check('an edited description is what gets read', propsInFrame(board, rioClose, 'Close on Rio. The fuse smoulders behind her.').join() === 'PROP-FUSE');
check('the schema accepts the new field', ShotContinuitySchema.safeParse(recorded.continuity).success);
check('and still accepts a shot without it', ShotContinuitySchema.safeParse(rioWide.continuity).success);

// The render that went wrong: a face among eight reference pictures.
const refsFor = (s: ParsedStoryboard['shots'][number]) =>
  attachedReferences({ parsed: board, shot: s, refUrl: () => 'u', model: 'gemini-2.5-flash-image' }).map((r) => r.id).join();
check('a Rio close-up now carries her and the place, nothing else', refsFor(rioClose) === 'CHAR-RIO,LOC-PLAZA-NIGHT', refsFor(rioClose));
check('the orb close-up carries the orb and the place', refsFor(orbClose) === 'LOC-PLAZA-NIGHT,PROP-BRASS-ORB', refsFor(orbClose));

console.log(
  fail === 0
    ? `\x1b[32m  ✔ in frame: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
