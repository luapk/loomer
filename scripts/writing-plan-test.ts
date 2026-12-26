/** Unit checks for two-pass writing: the plan, the grouping, the assembly. */
import {
  buildPlanRequest,
  buildShotsRequest,
  splitPlan,
  parseShotTable,
  planGroups,
  countShotBlocks,
  extractShotBlocks,
  readGroupOutput,
  assembleBoard,
  composeLive,
  type PlannedShot,
} from '../src/lib/writing-plan.js';
import { trimToLastCompleteShot } from '../src/lib/partial-markdown.js';
import { analyseWriting } from '../src/lib/generation-progress.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const KEY_FRAME =
  '#### Key frame prompt\n\n> Wide shot, eye-level, 35mm at f/4, with enough prose here to clear the completeness threshold that guards against half-written blocks being read as real ones.';

function block(n: number, complete = true): string {
  const head = `### Shot ${String(n).padStart(2, '0')} — LOC-ROOM — A beat\n\n**Function**: Advance the scene.\n\n`;
  return complete ? `${head}${KEY_FRAME}\n\n---` : `${head}**Grammar**:\n- Scale: WS`;
}

function row(n: number, loc: string): string {
  return `| ${String(n).padStart(2, '0')} | MS | Static | ${loc} | CHAR-DON | → | Beat ${n} |`;
}

function plan(locs: string[]): string {
  return [
    '# The Interrogation',
    'A 30-second spot, 16:9.',
    '## Narrative arc\nA man is questioned.',
    '## Style lock\nHard overhead light.',
    '## Continuity Bible\n\n### Characters\n\n#### CHAR-DON\nA heavy-set man.\n\n### Locations\n\n#### LOC-ROOM\nA bare room.',
    `## Shot list summary\n\n| # | Scale | Camera | Loc | Subject(s) | Direction | Function |\n|---|---|---|---|---|---|---|\n${locs.map((l, i) => row(i + 1, l)).join('\n')}`,
    '## Scene geography\n\n**LOC-ROOM**: axis runs door to chair; camera stays on the window side.',
    '## Followability audit\n\n✅ Establishing logic: wide at shot 01.',
  ].join('\n\n');
}

const shotsAt = (locs: string[]): PlannedShot[] => parseShotTable(plan(locs)) ?? [];

// ── Requests ────────────────────────────────────────────────────────────────
{
  const req = buildPlanRequest('INT. ROOM — NIGHT\nA man waits.');
  check('plan request carries the script', req.includes('A man waits.'));
  check('plan request forbids shot blocks', req.includes('Do not write any `### Shot` blocks'));
  check('plan request asks for scene geography', req.includes('## Scene geography'));
  check('no existing-bible block unless one is given', !req.includes('<existing_bible>'));

  const carried = buildPlanRequest('Script.', '#### CHAR-DON\nA heavy-set man.');
  check('existing bible is carried when given', carried.includes('<existing_bible>') && carried.includes('CHAR-DON'));
  check('blank existing bible is ignored', !buildPlanRequest('Script.', '   ').includes('<existing_bible>'));
}
{
  const a = buildShotsRequest({ script: 'S', head: 'HEAD', geography: '## Scene geography\nAxis.', totalShots: 12, shots: [1, 2, 3] });
  const b = buildShotsRequest({ script: 'S', head: 'HEAD', geography: '## Scene geography\nAxis.', totalShots: 12, shots: [7] });
  check('context is identical across groups (cacheable)', a.context === b.context);
  check('context includes plan and geography', a.context.includes('HEAD') && a.context.includes('Axis.'));
  check('instruction names the shots, padded', a.instruction.includes('shots 01, 02, 03 only'));
  check('single shot reads naturally', b.instruction.includes('shot 07 only'));
}

// ── Splitting the plan ──────────────────────────────────────────────────────
{
  const split = splitPlan(plan(['LOC-ROOM', 'LOC-ROOM']));
  check('head keeps the bible', split.head.includes('## Continuity Bible'));
  check('head keeps the shot list', split.head.includes('## Shot list summary'));
  check('head drops geography', !split.head.includes('Scene geography'));
  check('head drops the audit', !split.head.includes('Followability audit'));
  check('geography is captured', split.geography.includes('window side'));
  check('audit is captured', split.audit.startsWith('## Followability audit'));
}
{
  // Audit written before geography: sections are found by title, not order.
  const md = '# T\n\n## Shot list summary\n\n| # |\n|---|\n| 01 |\n\n## Followability audit\n\nFine.\n\n## Scene geography\n\nAxis.';
  const split = splitPlan(md);
  check('reordered sections still split', split.audit.includes('Fine.') && split.geography.includes('Axis.'));
  check('audit does not swallow geography', !split.audit.includes('Axis.'));
}
{
  const split = splitPlan('# T\n\n## Continuity Bible\n\nx');
  check('missing geography is empty, not an error', split.geography === '' && split.audit === '');
}
{
  // An H3 must not be mistaken for an H2 boundary.
  const split = splitPlan('# T\n\n## Continuity Bible\n\n### Characters\n\n#### CHAR-A\nx\n\n## Followability audit\n\nok');
  check('H3 headings stay inside their section', split.head.includes('#### CHAR-A'));
}

// ── Reading the shot table ──────────────────────────────────────────────────
{
  const shots = shotsAt(['LOC-A', 'LOC-B', 'LOC-A']);
  check('reads one row per shot', shots.length === 3);
  check('reads the location column', shots[1]?.location === 'LOC-B');
  check('reads the function column', shots[2]?.func === 'Beat 3');
  check('skips the separator row', shots[0]?.number === 1);
}
{
  const gap = plan(['LOC-A', 'LOC-A']).replace('| 02 |', '| 03 |');
  check('a gap in numbering is rejected', parseShotTable(gap) === null);
  const dup = plan(['LOC-A', 'LOC-A']).replace('| 02 |', '| 01 |');
  check('a repeated number is rejected', parseShotTable(dup) === null);
  check('no table is rejected', parseShotTable('# T\n\n## Continuity Bible\n\nx') === null);
}
{
  // Reordered columns are read by header name.
  const md = '## Shot list summary\n\n| # | Loc | Scale | Camera | Subject(s) | Direction | Function |\n|---|---|---|---|---|---|---|\n| 01 | LOC-X | WS | Pan | — | → | Open |';
  const shots = parseShotTable(md);
  check('columns are located by header', shots?.[0]?.location === 'LOC-X' && shots?.[0]?.scale === 'WS');
}
{
  const md = '## Shot list summary\n\n| # | Scale | Camera | Loc | Subject(s) | Direction | Function |\n|---|---|---|---|---|---|---|\n| 1 | WS | Pan | `LOC-X` | — | → | Open |\n| 2 | MS | Static | LOC-X | — | → | Next |';
  check('unpadded numbers are accepted', parseShotTable(md)?.length === 2);
}

// ── Grouping ────────────────────────────────────────────────────────────────
{
  const groups = planGroups(shotsAt(Array(4).fill('LOC-A')), 6);
  check('a short single-location board is one group', groups.length === 1 && groups[0]!.shots.length === 4);
}
{
  const groups = planGroups(shotsAt(Array(14).fill('LOC-A')), 6);
  check('a long location is split', groups.length === 3);
  check('split is balanced', groups.every((g) => g.shots.length >= 4 && g.shots.length <= 5), JSON.stringify(groups));
  const all = groups.flatMap((g) => g.shots).sort((a, b) => a - b);
  check('every shot is assigned exactly once', all.length === 14 && all.every((n, i) => n === i + 1));
}
{
  // Intercut: A B A B A B A B — each location stays with one writer.
  const groups = planGroups(shotsAt(['LOC-A', 'LOC-B', 'LOC-A', 'LOC-B', 'LOC-A', 'LOC-B', 'LOC-A', 'LOC-B']), 4);
  check('intercut locations are not interleaved', groups.length === 2);
  check('location A keeps its shots together', JSON.stringify(groups[0]!.shots) === '[1,3,5,7]');
  check('location B keeps its shots together', JSON.stringify(groups[1]!.shots) === '[2,4,6,8]');
}
{
  // Eight one-shot locations pack into few requests.
  const groups = planGroups(shotsAt(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((l) => `LOC-${l}`)), 6);
  check('one-shot locations are packed', groups.length === 2, JSON.stringify(groups));
  check('groups are indexed in order', groups.every((g, i) => g.index === i));
}
{
  // `LOC-A` and LOC-A with backticks are the same place.
  const md = plan(['LOC-A', '`LOC-A`', 'LOC-A']);
  const groups = planGroups(parseShotTable(md) ?? [], 6);
  check('location formatting does not split a location', groups.length === 1);
}
{
  const groups = planGroups(shotsAt(Array(45).fill('LOC-A')), 6);
  check('45 shots fit in eight groups of at most six', groups.length === 8 && groups.every((g) => g.shots.length <= 6));
}

// ── Reading writer output ───────────────────────────────────────────────────
{
  const text = `Here are the blocks.\n\n${block(3)}\n\n${block(4)}\n\n## Followability audit\n\nstray`;
  const blocks = extractShotBlocks(text);
  check('blocks are keyed by number', blocks.has(3) && blocks.has(4) && blocks.size === 2);
  check('preamble is dropped', !blocks.get(3)!.includes('Here are'));
  check('a stray audit is cut off the last block', !blocks.get(4)!.includes('stray'));
  check('countShotBlocks agrees', countShotBlocks(text) === 2);
}
{
  const out = readGroupOutput(`${block(1)}\n\n${block(2, false)}`, [1, 2, 3]);
  check('complete block is kept', out.blocks.has(1));
  check('half-written block is reported missing', out.missing.includes(2));
  check('absent block is reported missing', out.missing.includes(3));
}
{
  const out = readGroupOutput(`${block(1)}\n\n${block(9)}`, [1]);
  check('blocks for unrequested shots are discarded', out.blocks.size === 1 && !out.blocks.has(9));
}
{
  const out = readGroupOutput('### Shot 7 — LOC-ROOM — Beat\n\n' + KEY_FRAME, [7]);
  check('unpadded heading still matches', out.blocks.has(7));
}

// ── Assembly ────────────────────────────────────────────────────────────────
{
  const split = splitPlan(plan(['LOC-ROOM', 'LOC-ROOM', 'LOC-ROOM']));
  const blocks = new Map([[2, block(2)], [1, block(1)], [3, block(3)]]);
  const board = assembleBoard({ head: split.head, audit: split.audit, totalShots: 3, blocks });
  check('all shots included', board.shotsIncluded === 3 && board.missing.length === 0);
  check('shots are in numeric order', board.markdown.indexOf('### Shot 01') < board.markdown.indexOf('### Shot 02')
    && board.markdown.indexOf('### Shot 02') < board.markdown.indexOf('### Shot 03'));
  check('audit follows the shots', board.markdown.indexOf('## Followability audit') > board.markdown.indexOf('### Shot 03'));
  check('geography is not shipped', !board.markdown.includes('Scene geography'));
  check('per-shot heading sits after the table', board.markdown.indexOf('## Per-shot blocks') > board.markdown.indexOf('## Shot list summary'));

  // The assembled board must read as finished to the code that consumes it.
  const salvage = trimToLastCompleteShot(board.markdown);
  check('assembled board reads as complete', salvage.complete && salvage.shotsKept === 3);
  const progress = analyseWriting(board.markdown);
  check('progress sees the planned total', progress.totalShots === 3 && progress.shotsWritten === 3);
  check('table still parses out of the assembled board', parseShotTable(board.markdown)?.length === 3);
}
{
  const split = splitPlan(plan(Array(5).fill('LOC-ROOM')));
  const blocks = new Map([[1, block(1)], [2, block(2)], [4, block(4)], [5, block(5)]]);
  const board = assembleBoard({ head: split.head, audit: split.audit, totalShots: 5, blocks });
  check('board stops before a hole', board.shotsIncluded === 2);
  check('missing shot is reported', JSON.stringify(board.missing) === '[3]');
  check('shots after the hole are left out', !board.markdown.includes('### Shot 04'));
  check('audit is withheld from a short board', !board.markdown.includes('Followability audit'));
}
{
  const live = composeLive('# T\n\n## Shot list summary\n\n| # |\n|---|\n| 01 |\n| 02 |', [block(1), '', '### Shot 02 — LOC — half']);
  const progress = analyseWriting(live);
  check('live view counts shots begun', progress.shotsWritten === 2);
  check('live view knows the total', progress.totalShots === 2);
  check('live view is in the shots phase', progress.phase === 'shots');
}

console.log(
  fail === 0
    ? `\x1b[32m  ✔ writing plan: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
