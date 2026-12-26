/**
 * Two-pass writing: the plan, and how the shots are divided up.
 *
 * The storyboard used to be written in one request — bible, shot list and
 * every shot block as a single stream. Output tokens arrive at a fixed rate,
 * so a 30-shot board took about ten minutes and a 45-shot one outlived the
 * 800-second function limit and was lost.
 *
 * The skill's own workflow already has the seam. Steps 1–4 produce the
 * continuity bible and an annotated shot list "before writing prompts"; Step 5
 * writes the shot blocks against them. So:
 *
 *   Pass 1  the plan — style lock, bible, shot list, scene geography, audit.
 *           One request. Everything later requests need to agree on.
 *   Pass 2  the shot blocks, in groups, several requests at once, each given
 *           the script and the whole plan.
 *
 * The skill is the system prompt for both, unmodified, and both write markdown
 * in the skill's template — see docs/decisions/REVISIT-two-pass-writing.md.
 *
 * This module is pure: request text, table parsing, grouping, assembly.
 */
import { blockIsComplete } from './partial-markdown';

export type PlannedShot = {
  number: number;
  scale: string;
  camera: string;
  location: string;
  subjects: string;
  direction: string;
  func: string;
};

export type ShotGroup = {
  index: number;
  /** Shot numbers this group writes, ascending. */
  shots: number[];
};

export type SplitPlan = {
  /** Title through the shot list summary — the part that ships in the board. */
  head: string;
  /** Per-location axis notes. Given to the shot writers, not shipped. */
  geography: string;
  /** The followability audit section, shipped after the shot blocks. */
  audit: string;
};

const SHOT_HEADING = /^###\s+Shot\s+0*(\d{1,3})\b/gim;
const H2 = /^##(?!#)\s+(.+)$/gm;

// ── Requests ────────────────────────────────────────────────────────────────

/**
 * The user turn for pass 1.
 *
 * `existingBible` carries entries from an earlier board so a script written in
 * two sittings keeps one cast: the same IDs, the same descriptions, and so the
 * same reference stills.
 */
export function buildPlanRequest(script: string, existingBible?: string): string {
  const carried = existingBible?.trim()
    ? `\n\n<existing_bible>\n${existingBible.trim()}\n</existing_bible>\n\n` +
      'The entries in <existing_bible> come from an earlier board of the same production, and their reference stills are already approved. ' +
      'Where this script uses one of those characters, locations or props, reuse its ID and copy its entry word for word. ' +
      'Add new entries only for things the existing bible does not cover, and leave out existing entries this script never uses.'
    : '';

  return (
    `<script>\n${script.trim()}\n</script>${carried}\n\n` +
    'Storyboard this script. This request is the planning half of the job: work through Steps 1 to 4 of the workflow, then run the Step 6 audit against the shot list, and stop there. ' +
    'Step 5, the per-shot blocks, is written afterwards in separate requests that each cover a few shots and run at the same time. ' +
    'The plan you write here is the only thing those requests share, so anything two shots must agree on has to be settled in it.\n\n' +
    'Nobody can answer questions in this pipeline. Where the brief leaves something open, make the strongest assumption and flag it inline.\n\n' +
    'Write, in the output template\'s structure and order:\n' +
    '1. The title, intro line, `## Narrative arc` and `## Style lock`.\n' +
    '2. `## Continuity Bible` with every character, location and prop entry in full.\n' +
    '3. `## Shot list summary`, one row per shot, numbered from 01 with no gaps.\n' +
    '4. `## Scene geography`: for each location in the shot list, two or three lines fixing the line of interest, which side of it the camera stays on, where each character sits in frame (left or right), and any deliberate crossing with the shot it happens on. ' +
    'The shot writers hold to this, so a location that is written by two different requests still has one axis.\n' +
    '5. `## Followability audit`: the audit footer, run against the shot list as planned. Where the audit finds a problem, fix the shot list rather than describing the problem.\n\n' +
    'Do not write any `### Shot` blocks in this response.'
  );
}

/**
 * The user turn for one pass-2 request, in two parts.
 *
 * `context` is identical for every group on a board, so it sits behind a cache
 * breakpoint and only the first request pays for it. `instruction` names the
 * shots and is the only part that varies.
 */
export function buildShotsRequest(input: {
  script: string;
  head: string;
  geography: string;
  totalShots: number;
  shots: number[];
}): { context: string; instruction: string } {
  const geography = input.geography.trim() ? `\n\n${input.geography.trim()}` : '';
  const context =
    `<script>\n${input.script.trim()}\n</script>\n\n` +
    `<plan>\n${input.head.trim()}${geography}\n</plan>\n\n` +
    `The plan above is this storyboard's Steps 1 to 4, already written and fixed. It has ${input.totalShots} shots.`;

  const list = input.shots.map(padShot).join(', ');
  const instruction =
    `Write Step 5 for ${input.shots.length === 1 ? 'shot' : 'shots'} ${list} only: the full per-shot block for each, following the per-shot block template exactly.\n\n` +
    'Other requests are writing the remaining shots against the same plan at this moment, so the plan is not open for revision. ' +
    'Keep each shot\'s number, location, scale, camera, subjects, direction and function as the shot list has them, and do not add, merge, split or drop shots. ' +
    'Hold the line of interest and screen positions that Scene geography sets for the location. ' +
    'Where a block refers to its neighbours (the 30° check, cut in, cut out), read the neighbours from the shot list, including ones you are not writing.\n\n' +
    'Output only the shot blocks, in ascending order, starting at the first `### Shot` heading. Nothing before the first block and nothing after the last.';

  return { context, instruction };
}

export function padShot(n: number): string {
  return String(n).padStart(2, '0');
}

// ── Reading the plan ────────────────────────────────────────────────────────

type Section = { title: string; text: string };

/** Splits markdown into its preamble and H2 sections, in order. */
function h2Sections(markdown: string): { preamble: string; sections: Section[] } {
  H2.lastIndex = 0;
  const marks: { index: number; title: string }[] = [];
  let match: RegExpExecArray | null;
  while ((match = H2.exec(markdown)) !== null) {
    marks.push({ index: match.index, title: (match[1] ?? '').trim() });
  }
  if (marks.length === 0) return { preamble: markdown, sections: [] };

  const sections = marks.map((mark, i) => ({
    title: mark.title,
    text: markdown.slice(mark.index, marks[i + 1]?.index ?? markdown.length),
  }));
  return { preamble: markdown.slice(0, marks[0]!.index), sections };
}

const isGeography = (title: string) => /^scene geography/i.test(title);
const isAudit = (title: string) => /^followability audit/i.test(title);
const isShotBlocks = (title: string) => /^per-shot blocks/i.test(title);

/**
 * Separates what ships from what only the shot writers see.
 *
 * Sections are picked out by title rather than position, so a plan that puts
 * the audit before the geography still splits correctly.
 */
export function splitPlan(markdown: string): SplitPlan {
  const { preamble, sections } = h2Sections(markdown);
  const head: string[] = [preamble];
  let geography = '';
  let audit = '';

  for (const section of sections) {
    if (isGeography(section.title)) geography = section.text.trim();
    else if (isAudit(section.title)) audit = section.text.trim();
    else if (isShotBlocks(section.title)) continue;
    else head.push(section.text);
  }

  return { head: head.join('').trim(), geography, audit };
}

/** How many `### Shot` blocks the markdown contains. */
export function countShotBlocks(markdown: string): number {
  SHOT_HEADING.lastIndex = 0;
  let count = 0;
  while (SHOT_HEADING.exec(markdown) !== null) count++;
  return count;
}

function cells(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/**
 * Reads the shot list summary table.
 *
 * Returns null unless the table numbers its shots 1..N with no gaps or
 * repeats. Pass 2 addresses shots by number, so a table that can't be trusted
 * on numbering can't be fanned out — the caller falls back to one request.
 */
export function parseShotTable(markdown: string): PlannedShot[] | null {
  const { sections } = h2Sections(markdown);
  const table = sections.find((s) => /^shot list summary/i.test(s.title));
  if (!table) return null;

  const lines = table.text.split('\n').filter((line) => line.trim().startsWith('|'));
  if (lines.length < 3) return null;

  // Column positions come from the header, so a table that adds or reorders a
  // column is still read correctly. Template order is the fallback.
  const header = cells(lines[0]!).map((h) => h.toLowerCase());
  const col = (pattern: RegExp, fallback: number) => {
    const found = header.findIndex((h) => pattern.test(h));
    return found === -1 ? fallback : found;
  };
  const at = {
    number: col(/^#$|^no\.?$|^shot$/, 0),
    scale: col(/scale/, 1),
    camera: col(/camera|move/, 2),
    location: col(/^loc/, 3),
    subjects: col(/subject/, 4),
    direction: col(/direction/, 5),
    func: col(/function/, 6),
  };

  const shots: PlannedShot[] = [];
  for (const line of lines.slice(1)) {
    const row = cells(line);
    const number = Number.parseInt(row[at.number] ?? '', 10);
    if (!Number.isFinite(number)) continue; // separator or stray row
    shots.push({
      number,
      scale: row[at.scale] ?? '',
      camera: row[at.camera] ?? '',
      location: row[at.location] ?? '',
      subjects: row[at.subjects] ?? '',
      direction: row[at.direction] ?? '',
      func: row[at.func] ?? '',
    });
  }

  if (shots.length === 0) return null;
  for (let i = 0; i < shots.length; i++) {
    if (shots[i]!.number !== i + 1) return null;
  }
  return shots;
}

// ── Dividing the work ───────────────────────────────────────────────────────

function locationKey(shot: PlannedShot): string {
  return shot.location.replace(/[`*\s]/g, '').toUpperCase() || '—';
}

/** Splits a run into `parts` consecutive pieces of near-equal size. */
function balanced(numbers: number[], parts: number): number[][] {
  const out: number[][] = [];
  const size = Math.ceil(numbers.length / parts);
  for (let i = 0; i < numbers.length; i += size) out.push(numbers.slice(i, i + size));
  return out;
}

/**
 * Groups shots for pass 2.
 *
 * Shots at one location stay with one writer wherever they fall in the cut, so
 * an intercut sequence (A, B, A, B) still has a single hand on each location's
 * axis and screen positions. A location with more shots than `maxPerGroup` is
 * split evenly; small locations are packed together so a board with eight
 * one-shot locations doesn't become eight requests.
 */
export function planGroups(shots: PlannedShot[], maxPerGroup = 6): ShotGroup[] {
  const byLocation = new Map<string, number[]>();
  for (const shot of shots) {
    const key = locationKey(shot);
    const list = byLocation.get(key);
    if (list) list.push(shot.number);
    else byLocation.set(key, [shot.number]);
  }

  const runs: number[][] = [];
  for (const numbers of byLocation.values()) {
    const parts = Math.ceil(numbers.length / maxPerGroup);
    runs.push(...balanced(numbers, parts));
  }
  runs.sort((a, b) => a[0]! - b[0]!);

  // Pack neighbouring runs while they fit.
  const packed: number[][] = [];
  for (const run of runs) {
    const last = packed[packed.length - 1];
    if (last && last.length + run.length <= maxPerGroup) last.push(...run);
    else packed.push([...run]);
  }

  return packed.map((numbers, index) => ({
    index,
    shots: [...numbers].sort((a, b) => a - b),
  }));
}

// ── Reading what the writers return ─────────────────────────────────────────

/**
 * Pulls shot blocks out of a writer's response, keyed by shot number.
 *
 * Anything before the first heading is dropped, and the last block is cut at
 * the first H2 so a writer that appends an audit doesn't smuggle a second one
 * into the board. If a number appears twice the later block wins.
 */
export function extractShotBlocks(text: string): Map<number, string> {
  SHOT_HEADING.lastIndex = 0;
  const marks: { index: number; number: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = SHOT_HEADING.exec(text)) !== null) {
    marks.push({ index: match.index, number: Number.parseInt(match[1] ?? '', 10) });
  }

  const blocks = new Map<number, string>();
  marks.forEach((mark, i) => {
    let block = text.slice(mark.index, marks[i + 1]?.index ?? text.length);
    const strayH2 = block.search(/\n##(?!#)\s/);
    if (strayH2 !== -1) block = block.slice(0, strayH2);
    blocks.set(mark.number, block.trim());
  });
  return blocks;
}

/**
 * Checks a writer's response against the shots it was asked for.
 *
 * A block counts only if it reached its key frame prompt. Blocks for shots
 * that weren't requested are discarded: another writer owns them.
 */
export function readGroupOutput(
  text: string,
  wanted: number[],
): { blocks: Map<number, string>; missing: number[] } {
  const found = extractShotBlocks(text);
  const blocks = new Map<number, string>();
  const missing: number[] = [];
  for (const number of wanted) {
    const block = found.get(number);
    if (block && blockIsComplete(block)) blocks.set(number, block);
    else missing.push(number);
  }
  return { blocks, missing };
}

// ── Assembly ────────────────────────────────────────────────────────────────

export type AssembledBoard = {
  markdown: string;
  /** Shots included, always 1..n with no gaps. */
  shotsIncluded: number;
  /** Planned shots that could not be included. */
  missing: number[];
};

/**
 * Builds the finished board in the skill's template order.
 *
 * Downstream code addresses shots by position, so a board can't ship with a
 * hole in its numbering. If a shot is missing, the board stops at the last
 * shot before it — the same rule the salvage path applies to a board that was
 * cut off — and the caller is told what was left out.
 */
export function assembleBoard(input: {
  head: string;
  audit: string;
  totalShots: number;
  blocks: Map<number, string>;
}): AssembledBoard {
  const ordered: string[] = [];
  let included = 0;
  for (let n = 1; n <= input.totalShots; n++) {
    const block = input.blocks.get(n);
    if (!block) break;
    ordered.push(block);
    included = n;
  }

  const missing: number[] = [];
  for (let n = 1; n <= input.totalShots; n++) {
    if (!input.blocks.has(n)) missing.push(n);
  }

  const parts = [input.head.trim(), '## Per-shot blocks', ...ordered];
  // The audit was run against the plan. It only describes the board that
  // ships if every planned shot is in it.
  if (input.audit.trim() && missing.length === 0) parts.push(input.audit.trim());

  return { markdown: parts.join('\n\n') + '\n', shotsIncluded: included, missing };
}

/**
 * The board as it stands mid-write, for the live progress readout.
 *
 * Not for parsing: it includes half-written blocks, in group order rather than
 * shot order.
 */
export function composeLive(head: string, groupTexts: string[]): string {
  const written = groupTexts.map((t) => t.trim()).filter(Boolean);
  return [head.trim(), '## Per-shot blocks', ...written].join('\n\n');
}
