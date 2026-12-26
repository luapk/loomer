/** Unit checks for tracking the look each reference was made in. */
import { styleKey, withMadeIn, refsOutOfStyle, describeStyleKey, UPLOADED } from '../src/lib/ref-style.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

check('photoreal is its own key', styleKey('PHOTOREAL', null) === 'PHOTOREAL');
check('a style id is ignored outside named-style mode', styleKey('PHOTOREAL', 'abc') === 'PHOTOREAL');
check('named styles are told apart', styleKey('STYLE_REF', 'a') !== styleKey('STYLE_REF', 'b'));

const made = withMadeIn({ 'u1': 'PHOTOREAL' }, ['u2', 'u3'], 'WATERCOLOUR_SKETCH');
check('new candidates are recorded', made['u2'] === 'WATERCOLOUR_SKETCH' && made['u3'] === 'WATERCOLOUR_SKETCH');
check('earlier ones are kept', made['u1'] === 'PHOTOREAL');
check('starts from nothing', withMadeIn(undefined, ['u'], 'PHOTOREAL')['u'] === 'PHOTOREAL');

const stills = {
  'CHAR-MAN': { selected: 'man-photo', made_in: { 'man-photo': 'PHOTOREAL', 'man-sketch': 'WATERCOLOUR_SKETCH' } },
  'CHAR-HEADBAND': { selected: 'hb-sketch', made_in: { 'hb-sketch': 'WATERCOLOUR_SKETCH' } },
  'PROP-BRUSH': { selected: 'brush-upload', made_in: { 'brush-upload': UPLOADED } },
  'LOC-GYM': { selected: 'gym-old' },
  'LOC-CAFE': { selected: null, made_in: { 'cafe': 'PHOTOREAL' } },
};
const onSketch = refsOutOfStyle(stills, 'WATERCOLOUR_SKETCH');
check('a reference made in another look is listed', onSketch.length === 1 && onSketch[0]!.entityId === 'CHAR-MAN' && onSketch[0]!.madeIn === 'PHOTOREAL');
check('it is the approved still that is judged, not its other candidates',
  refsOutOfStyle({ a: { selected: 'man-sketch', made_in: stills['CHAR-MAN'].made_in } }, 'WATERCOLOUR_SKETCH').length === 0);
check('an upload is never listed', !onSketch.some((m) => m.entityId === 'PROP-BRUSH'));
check('a still with no record is not judged', !onSketch.some((m) => m.entityId === 'LOC-GYM'));
check('an unapproved entity is not judged', !onSketch.some((m) => m.entityId === 'LOC-CAFE'));
check('on the matching look nothing is listed for it', refsOutOfStyle(stills, 'PHOTOREAL').map((m) => m.entityId).join() === 'CHAR-HEADBAND');
check('a different named style is a different look',
  refsOutOfStyle({ a: { selected: 'u', made_in: { u: 'STYLE_REF:one' } } }, 'STYLE_REF:two').length === 1);

check('keys read as words', describeStyleKey('PHOTOREAL') === 'Photoreal' && describeStyleKey('WATERCOLOUR_SKETCH') === 'Pencil and watercolour');
check('a named style uses its name', describeStyleKey('STYLE_REF:one', () => 'Noir') === 'Noir');
check('a deleted named style still reads', describeStyleKey('STYLE_REF:gone') === 'another named style');

console.log(
  fail === 0
    ? `\x1b[32m  ✔ ref style: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
