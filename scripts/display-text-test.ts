/** Unit checks for tidying model-written text on its way to the screen. */
import { displayText } from '../src/lib/display-text.js';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) pass++;
  else { fail++; console.log(`\x1b[31m  ✘ ${name}\x1b[0m ${detail}`); }
}

check('a spaced em dash becomes a comma', displayText('Café — morning') === 'Café, morning');
check('an unspaced em dash becomes a comma', displayText('calm—then not') === 'calm, then not');
check('a spaced en dash used as a dash becomes a comma', displayText('calm – the other is not') === 'calm, the other is not');
check('a number range keeps its en dash', displayText('shots 3 – 5') === 'shots 3 – 5' && displayText('shots 3–5') === 'shots 3–5');
check('hyphens are left alone', displayText('close-up, CHAR-MAN') === 'close-up, CHAR-MAN');
check('an entity heading reads cleanly', displayText('#### CHAR-MAN — The Man') === '#### CHAR-MAN, The Man');
check('nothing in, empty string out', displayText(null) === '' && displayText(undefined) === '' && displayText('') === '');
check('clean text is returned unchanged', displayText('Sets up a man who notices everything.') === 'Sets up a man who notices everything.');

console.log(fail === 0 ? `\x1b[32m  ✔ display text: ${pass} passed\x1b[0m` : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
