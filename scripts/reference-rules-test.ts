/** Unit checks for which reference stills must be drawn to match another. */
import { referenceBases, sameSubjectNote, baseNote, PLAIN_SURFACES_RULE, PLAIN_SURFACES_REPRISE } from '../src/lib/reference-rules.js';
import { SINGLE_FRAME_GUARD } from '../src/lib/shot-prompt.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const ent = (id: string, name: string, text = '', extra: Record<string, unknown> = {}) => ({
  id, name, full_description: text, reference_still_prompt: `${name}.`, generates_reference_still: true, ...extra,
});
const board = (over: Partial<Record<'characters' | 'locations' | 'props', unknown[]>>) =>
  ({ characters: [], locations: [], props: [], ...over }) as unknown as ParsedStoryboard;

// The ship that came back as two ships.
const ship = board({ props: [
  ent('PROP-STORMCUNT-WIREFRAME', 'The Stormcunt (wireframe)', 'A ship drawn in white lines.'),
  ent('PROP-STORMCUNT-SOLID', 'The Stormcunt (solid)', 'Gloss black hull.'),
  ent('PROP-BRASS-ORB', 'Brass orb'),
  ent('PROP-BRASS-KEY', 'Brass key'),
] });
const shipBases = referenceBases(ship);
check('two states of one thing share a name once the brackets go', shipBases['PROP-STORMCUNT-SOLID'] === 'PROP-STORMCUNT-WIREFRAME', JSON.stringify(shipBases));
check('the first one in the Bible is the base', !('PROP-STORMCUNT-WIREFRAME' in shipBases));
check('sharing an adjective is not being the same thing', !('PROP-BRASS-KEY' in shipBases) && !('PROP-BRASS-ORB' in shipBases));

const family = board({ props: [
  ent('PROP-STORMCUNT-WIREFRAME', 'Ship in wireframe state', 'A skeleton of thin white-glowing lines.'),
  ent('PROP-STORMCUNT-SOLID', 'Ship in solid state', 'Gloss black metal. The same form as the wireframe but now opaque.'),
  ent('PROP-BRASS-ORB', 'Orb', 'A brass sphere.'),
  ent('PROP-BRASS-KEY', 'Key', 'A brass key.'),
] });
check('IDs alike to the last part, one naming the other, are one thing', referenceBases(family)['PROP-STORMCUNT-SOLID'] === 'PROP-STORMCUNT-WIREFRAME', JSON.stringify(referenceBases(family)));
check('IDs alike to the last part and nothing more are not', Object.keys(referenceBases(family)).length === 1);

const named = board({ props: [
  ent('PROP-SHIP-LINES', 'Wireframe ship'),
  ent('PROP-SHIP-BLACK', 'Solid ship', 'Same ship as PROP-SHIP-LINES, now solid.'),
  ent('PROP-SHIP-LINES-2', 'Other'),
] });
check('an entry that names another ID is drawn from it', referenceBases(named)['PROP-SHIP-BLACK'] === 'PROP-SHIP-LINES');
check('a longer ID is not mistaken for a shorter one', !('PROP-SHIP-LINES-2' in referenceBases(named)));

const places = board({ locations: [
  ent('LOC-PLAZA-NIGHT', 'The plaza'),
  ent('LOC-HAND', 'The chrome hand', 'The palm, twenty metres up.', { based_on: 'LOC-PLAZA-NIGHT' }),
  ent('LOC-PIER-DAY', 'Pier, day'),
  ent('LOC-PIER-NIGHT', 'Pier, night'),
  ent('LOC-PIERHEAD', 'Pierhead'),
] });
const placeBases = referenceBases(places);
check('the parser\'s link is taken', placeBases['LOC-HAND'] === 'LOC-PLAZA-NIGHT');
check('one place at two times of day is one place', placeBases['LOC-PIER-NIGHT'] === 'LOC-PIER-DAY');
check('a similar ID that is not a time of day stands alone', !('LOC-PIERHEAD' in placeBases));

const chain = board({ props: [
  ent('PROP-A', 'A'), ent('PROP-B', 'B', '', { based_on: 'PROP-A' }), ent('PROP-C', 'C', '', { based_on: 'PROP-B' }),
] });
check('a chain is drawn from its root', referenceBases(chain)['PROP-C'] === 'PROP-A' && referenceBases(chain)['PROP-B'] === 'PROP-A');
const loop = board({ props: [ent('PROP-A', 'A', '', { based_on: 'PROP-B' }), ent('PROP-B', 'B', '', { based_on: 'PROP-A' })] });
check('a loop links nothing', Object.keys(referenceBases(loop)).length === 0, JSON.stringify(referenceBases(loop)));
check('a link to itself or to nothing is ignored',
  Object.keys(referenceBases(board({ props: [ent('PROP-A', 'A', '', { based_on: 'PROP-A' }), ent('PROP-B', 'B', '', { based_on: 'PROP-GONE' })] }))).length === 0);

const cast = board({
  characters: [
    ent('CHAR-MAN', 'Our Man (civilian)', 'Forties. Salt-and-pepper beard, a small scar through the left eyebrow. Grey hoodie.'),
    ent('CHAR-MAN-DENTIST', 'Our Man (dentist)', 'Forties. Salt-and-pepper beard, a small scar through the left eyebrow. Navy scrubs and loupes.'),
    ent('CHAR-NARRATOR', 'Narrator (V.O.)'),
    ent('CHAR-GUARD-TALL', 'Guard (tall)', 'Six foot four, shaved head, heavy jaw.'),
    ent('CHAR-GUARD-SHORT', 'Guard (short)', 'Five foot five, red beard, round glasses.'),
  ],
  props: [ent('PROP-NOTE', 'Note', '', { generates_reference_still: false, based_on: 'PROP-NOTE-2' }), ent('PROP-NOTE-2', 'Note')],
});
check('two guises of one performer are drawn from one picture', referenceBases(cast)['CHAR-MAN-DENTIST'] === 'CHAR-MAN');
check('two people who share a role name are still two people', !('CHAR-GUARD-SHORT' in referenceBases(cast)));
check('a voice-over is never a base or a copy', !('CHAR-NARRATOR' in referenceBases(cast)));
check('an entity with no still of its own is left out', !('PROP-NOTE' in referenceBases(cast)) && !('PROP-NOTE-2' in referenceBases(cast)));
check('kinds do not match each other by name', Object.keys(referenceBases(board({ locations: [ent('LOC-HAND', 'The hand')], props: [ent('PROP-HAND', 'The hand')] }))).length === 0);

check('the note names the base and keeps the design', /shows The plaza\./.test(sameSubjectNote('The plaza')) && /keep the design identical/.test(sameSubjectNote('x')));
check('the lettering rule allows text the description spells out', /ONLY where the description below spells out the exact text/.test(PLAIN_SURFACES_RULE));

check('the frame guard forbids invented lettering too', /spells out the exact text/.test(SINGLE_FRAME_GUARD));

// ── A place linked to a different place ────────────────────────────────────
check('a street off a plaza is briefed as the same world', baseNote('LOC-STREET', 'LOC-PLAZA-NIGHT', 'The plaza').startsWith('[SAME WORLD'));
check('and told to share its architecture and paving', /same architecture/.test(baseNote('LOC-STREET', 'LOC-PLAZA-NIGHT', 'The plaza')) && /same paving/.test(baseNote('LOC-STREET', 'LOC-PLAZA-NIGHT', 'The plaza')));
check('a landmark inside a place is the same world too', baseNote('LOC-HAND', 'LOC-PLAZA-NIGHT', 'The plaza').startsWith('[SAME WORLD'));
check('one place at two hours is the same subject', baseNote('LOC-PIER-NIGHT', 'LOC-PIER-DAY', 'The pier').startsWith('[SAME SUBJECT'));
check('a prop in another state is the same subject', baseNote('PROP-SHIP-SOLID', 'PROP-SHIP-WIREFRAME', 'The ship').startsWith('[SAME SUBJECT'));
check('a character in another guise is the same subject', baseNote('CHAR-MAN-SCRUBS', 'CHAR-MAN', 'The Man').startsWith('[SAME SUBJECT'));
check('the closing reminder names a blank globe', /globe/.test(PLAIN_SURFACES_REPRISE) && /no words/.test(PLAIN_SURFACES_REPRISE));

console.log(
  fail === 0
    ? `\x1b[32m  ✔ reference rules: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
