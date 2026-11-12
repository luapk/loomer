/** Unit checks for salvaging a truncated storyboard. */
import {
  looksComplete,
  trimToLastCompleteShot,
  deriveTitle,
} from '../src/lib/partial-markdown.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const KEY_FRAME = (n: number) =>
  `#### Key frame prompt\n\nWide shot, eye-level, 35mm at f/4. Shot ${n} of the sequence, with enough prose here to clear the completeness threshold that guards against half-written blocks being parsed as real ones.`;

function shotBlock(n: number, complete = true): string {
  const head = `### Shot ${String(n).padStart(2, '0')} — LOC-ROOM — A beat\n\n**Function**: Advance the scene.\n\n`;
  return complete ? `${head}${KEY_FRAME(n)}\n\n` : `${head}**Grammar**: WS, eye-level\n\n`;
}

const HEADER = '# The Mafia Interrogation\n\n## Continuity Bible\n\n### Characters\n\n#### CHAR-DON\nA heavy-set man.\n\n';

// ── Completeness detection ──────────────────────────────────────────────────
check('audit section means complete', looksComplete(`${HEADER}## Followability audit\nAll clear.`));
check('no audit section means incomplete', !looksComplete(`${HEADER}${shotBlock(1)}`));

// ── A finished board is untouched ───────────────────────────────────────────
const finished = `${HEADER}${shotBlock(1)}${shotBlock(2)}## Followability audit\n\nAll clear.\n`;
const finishedResult = trimToLastCompleteShot(finished);
check('finished board is not trimmed', finishedResult.trimmed === false);
check('finished board is marked complete', finishedResult.complete === true);
check('finished board keeps every shot', finishedResult.shotsKept === 2, String(finishedResult.shotsKept));
check('finished markdown is byte-identical', finishedResult.markdown === finished);

// ── Cut mid-shot: the half-written block is dropped ─────────────────────────
const cut = `${HEADER}${shotBlock(1)}${shotBlock(2)}${shotBlock(3, false)}`;
const cutResult = trimToLastCompleteShot(cut);
check('truncated board is trimmed', cutResult.trimmed === true);
check('truncated board is not marked complete', cutResult.complete === false);
check('only whole shots are kept', cutResult.shotsKept === 2, String(cutResult.shotsKept));
check('the incomplete block is gone', !cutResult.markdown.includes('Shot 03'), cutResult.markdown.slice(-120));
check('the whole blocks survive', cutResult.markdown.includes('Shot 02'));
check('the bible survives', cutResult.markdown.includes('CHAR-DON'));

// ── Cut between shots: nothing to trim ──────────────────────────────────────
const betweenShots = `${HEADER}${shotBlock(1)}${shotBlock(2)}`;
const betweenResult = trimToLastCompleteShot(betweenShots);
check('a clean cut between blocks is not trimmed', betweenResult.trimmed === false);
check('a clean cut still reports incomplete', betweenResult.complete === false);
check('a clean cut keeps all shots', betweenResult.shotsKept === 2, String(betweenResult.shotsKept));

// ── Cut before any shot was written ─────────────────────────────────────────
const bibleOnly = trimToLastCompleteShot(HEADER);
check('bible-only salvage keeps no shots', bibleOnly.shotsKept === 0, String(bibleOnly.shotsKept));
check('bible-only salvage is not trimmed', bibleOnly.trimmed === false);

// A key frame heading with almost nothing under it is not a usable shot.
const stubbed = `${HEADER}${shotBlock(1)}### Shot 02 — LOC-ROOM — A beat\n\n#### Key frame prompt\n\nWide\n`;
const stubbedResult = trimToLastCompleteShot(stubbed);
check('a stub key frame prompt does not count', stubbedResult.shotsKept === 1, String(stubbedResult.shotsKept));
check('the stub is trimmed away', !stubbedResult.markdown.includes('Shot 02'));

// ── Title ───────────────────────────────────────────────────────────────────
check('title from H1', deriveTitle(HEADER) === 'The Mafia Interrogation', String(deriveTitle(HEADER)));
check('title is title-cased', deriveTitle('# the mafia interrogation') === 'The Mafia Interrogation');
check('no H1 yields null', deriveTitle('## Continuity Bible') === null);
check('empty yields null', deriveTitle('') === null);

// ── Idempotence: salvaging a salvaged board changes nothing ─────────────────
const twice = trimToLastCompleteShot(cutResult.markdown);
check('salvage is idempotent', twice.markdown === cutResult.markdown, twice.markdown.slice(-80));
check('idempotent salvage keeps the same count', twice.shotsKept === cutResult.shotsKept);

console.log(
  fail === 0
    ? `\x1b[32m  ✔ ${pass}/${pass + fail} partial markdown tests passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
