/** Unit checks for how a project's name is split into a name and the line under it. */
import { titleParts, toTitleCase, NAME_WORDS } from '../src/lib/title-parts.js';

let pass = 0;
let fail = 0;
function check(label: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
}

// The title that wrapped into three ragged lines on a phone.
check('a dash splits name from line', titleParts('Wrong Midnight — the Fuse to the Ship'),
  { name: 'Wrong Midnight', line: 'The Fuse to the Ship' });
check('so does a comma', titleParts('Wrong Midnight, the Fuse to the Ship'),
  { name: 'Wrong Midnight', line: 'The Fuse to the Ship' });
check('and a colon', titleParts('ORAL-B iO: The Healthiest Way to Brush'),
  { name: 'Oral-B iO', line: 'The Healthiest Way to Brush' });
check('and a plain hyphen with spaces', titleParts('Mafia - The Basement'), { name: 'Mafia', line: 'The Basement' });
check('a hyphen inside a word does not', titleParts('Oral-B Relaunch'), { name: 'Oral-B Relaunch', line: '' });

check('a short title is all name', titleParts('Seeded board'), { name: 'Seeded Board', line: '' });
check('three words is still all name', titleParts('Then there\'s brushing'), { name: 'Then There\'s Brushing', line: '' });
check('a long title keeps three words', titleParts('The Healthiest Way to Brush'),
  { name: 'The Healthiest Way', line: 'To Brush' });
check('a name does not end on a small word', titleParts('Leo and the Dolphin'), { name: 'Leo', line: 'And the Dolphin' });
check('a long first half spills into the line', titleParts('The Very Long First Half: A Second Half'),
  { name: 'The Very Long', line: 'First Half, a Second Half' });
check('the name never runs past the limit',
  ['a b c d e f', 'One, two', 'Wrong Midnight — the Fuse to the Ship', 'x'].every((t) => titleParts(t).name.split(' ').length <= NAME_WORDS), true);

check('the summary fills the line when the title has no more to give',
  titleParts('Seeded board', 'A punk lights a fuse. Nothing happens, until it does.'),
  { name: 'Seeded Board', line: 'A punk lights a fuse.' });
check('the title\'s own second half wins over the summary',
  titleParts('Wrong Midnight — the Fuse to the Ship', 'A punk lights a fuse.').line, 'The Fuse to the Ship');
check('a summary with no full stop is used whole', titleParts('Board', 'One line').line, 'One line');

check('no long dash reaches the screen', /[—–]/.test(JSON.stringify(titleParts('Wrong Midnight — the Fuse to the Ship'))), false);
check('stray spacing is tidied', titleParts('  Wrong   Midnight  —  the Fuse '), { name: 'Wrong Midnight', line: 'The Fuse' });
check('an empty title is empty', titleParts('   '), { name: '', line: '' });
check('title case keeps small words small', toTitleCase('the fuse to the ship'), 'The Fuse to the Ship');
check('a shouted title is calmed', titleParts('WRONG MIDNIGHT: THE FUSE TO THE SHIP'), { name: 'Wrong Midnight', line: 'The Fuse to the Ship' });
check('a capital inside a word is kept', toTitleCase('the iO from McCoy'), 'The iO from McCoy');

console.log(
  fail === 0
    ? `\x1b[32m  ✔ title parts: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
