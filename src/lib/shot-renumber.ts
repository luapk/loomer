/**
 * Keeps shot-number references true when the board is renumbered.
 *
 * Inserting, deleting or moving a frame renumbers every shot after it. The
 * shots themselves were always renumbered, but three things that point AT
 * shots by number were not:
 *
 *   - a prop's `state_transitions` ("Shots 05-09: wrists bound with rope")
 *   - the style lock's `registers` (from_shot / to_shot)
 *   - prose that names a shot ("30°+ from shot 04", audit notes)
 *
 * After a single insertion every one of those was off by one, which silently
 * moves a story-state change or a grade shift onto the wrong frame — the same
 * "the transformation fires a shot early" failure the story-state work exists
 * to prevent.
 *
 * Everything here is pure: the route computes the operation, this module
 * rewrites the references.
 */

import type { ParsedStoryboard } from '../schema/storyboard';

export type RenumberOp =
  | { kind: 'insert'; position: number }
  | { kind: 'delete'; shotNumber: number }
  | { kind: 'reorder'; from: number; to: number };

type Range = { from: number; to: number };

/** Where an existing shot lands after the operation. null means it was deleted. */
export function mapShotNumber(old: number, op: RenumberOp): number | null {
  switch (op.kind) {
    case 'insert':
      return old >= op.position ? old + 1 : old;
    case 'delete':
      if (old === op.shotNumber) return null;
      return old > op.shotNumber ? old - 1 : old;
    case 'reorder': {
      const { from, to } = op;
      if (old === from) return to;
      if (from < to && old > from && old <= to) return old - 1;
      if (from > to && old >= to && old < from) return old + 1;
      return old;
    }
  }
}

function toRuns(numbers: number[]): Range[] {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const runs: Range[] = [];
  for (const n of sorted) {
    const last = runs[runs.length - 1];
    if (last && n === last.to + 1) last.to = n;
    else runs.push({ from: n, to: n });
  }
  return runs;
}

/**
 * Maps an inclusive shot range through the operation.
 *
 * Returns contiguous runs: one in the common case, none when the only shot a
 * range covered was deleted, several when a reorder pulls a shot out of the
 * middle of an arc.
 *
 * A frame inserted strictly inside a range joins it — it sits between two
 * shots that share the state, so it shares the state. A frame inserted at
 * either edge does not: which side of the change it belongs to is the
 * author's call, and guessing wrong is exactly the bug this module fixes.
 */
export function remapRange(range: Range, op: RenumberOp, oldTotal: number): Range[] {
  const upper = Math.min(range.to, Math.max(oldTotal, range.from));
  const mapped: number[] = [];
  for (let n = range.from; n <= upper; n++) {
    const next = mapShotNumber(n, op);
    if (next !== null) mapped.push(next);
  }
  if (op.kind === 'insert' && op.position > range.from && op.position <= upper) {
    mapped.push(op.position);
  }
  return toRuns(mapped);
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

function rangeLabel(run: Range, width: number): string {
  return run.from === run.to
    ? `Shot ${pad(run.from, width)}`
    : `Shots ${pad(run.from, width)}-${pad(run.to, width)}`;
}

const TRANSITION_HEADER = /\bShots?\s+(\d{1,3})\s*(?:[-–—]\s*(\d{1,3}))?\s*:/gi;

/**
 * Rewrites the shot ranges inside a `state_transitions` string.
 *
 * The condition text is carried over untouched. A segment whose shots were all
 * deleted is dropped; one split by a reorder is repeated per run so the parser
 * in shot-state.ts still reads it.
 */
export function remapStateTransitions(
  text: string | null | undefined,
  op: RenumberOp,
  oldTotal: number,
): string | null {
  if (!text) return text ?? null;

  const heads: { from: number; to: number; width: number; start: number; end: number }[] = [];
  const header = new RegExp(TRANSITION_HEADER.source, 'gi');
  let match: RegExpExecArray | null;
  while ((match = header.exec(text)) !== null) {
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (to < from) continue;
    heads.push({
      from,
      to,
      width: (match[1] ?? '').length,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  if (heads.length === 0) return text;

  const preamble = text.slice(0, heads[0]!.start);
  const parts: string[] = [];
  heads.forEach((head, i) => {
    const stop = heads[i + 1]?.start ?? text.length;
    const body = text.slice(head.end, stop).trim();
    for (const run of remapRange(head, op, oldTotal)) {
      parts.push(`${rangeLabel(run, head.width)}: ${body}`);
    }
  });

  const rebuilt = `${preamble}${parts.join(' ')}`.trim();
  return rebuilt.length > 0 ? rebuilt : null;
}

type Register = NonNullable<ParsedStoryboard['style_lock']['registers']>[number];

/** Moves register boundaries with their shots; a register left with no shots is dropped. */
export function remapRegisters(
  registers: Register[] | null | undefined,
  op: RenumberOp,
  oldTotal: number,
): Register[] | null | undefined {
  if (!registers) return registers;
  return registers.flatMap((register) =>
    remapRange({ from: register.from_shot, to: register.to_shot }, op, oldTotal).map((run) => ({
      ...register,
      from_shot: run.from,
      to_shot: run.to,
    })),
  );
}

const MENTION = /\b(shots?)(\s+)(\d{1,3})(?:(\s*[-–—]\s*)(\d{1,3}))?/gi;

/**
 * Rewrites "shot 04" / "shots 03-06" mentions in free prose (30° notes, audit
 * lines). A mention of a deleted shot is left readable rather than pointed at
 * whichever shot inherited its number.
 */
export function remapShotMentions(text: string, op: RenumberOp, oldTotal: number): string {
  return text.replace(
    MENTION,
    (whole: string, word: string, gap: string, a: string, dash: string | undefined, b: string | undefined) => {
      const width = a.length;
      if (b === undefined) {
        const old = Number(a);
        if (old < 1 || old > oldTotal) return whole;
        const next = mapShotNumber(old, op);
        return next === null ? `${word}${gap}${a} (removed)` : `${word}${gap}${pad(next, width)}`;
      }
      const from = Number(a);
      const to = Number(b);
      if (to < from || from < 1 || from > oldTotal) return whole;
      const runs = remapRange({ from, to }, op, oldTotal);
      if (runs.length === 0) return `${word}${gap}${a}${dash ?? '-'}${b} (removed)`;
      return `${word}${gap}${runs
        .map((run) =>
          run.from === run.to
            ? pad(run.from, width)
            : `${pad(run.from, width)}${dash ?? '-'}${pad(run.to, width)}`,
        )
        .join(', ')}`;
    },
  );
}

/**
 * Applies the operation to every shot-number reference on the board EXCEPT the
 * shots' own `shot_number`, which the route sets when it rebuilds the list.
 *
 * `oldTotal` is the shot count before the operation.
 */
export function remapBoardShotRefs<T extends ParsedStoryboard>(
  board: T,
  op: RenumberOp,
  oldTotal: number,
): T {
  const mention = (text: string) => remapShotMentions(text, op, oldTotal);

  return {
    ...board,
    style_lock: {
      ...board.style_lock,
      ...(board.style_lock.registers !== undefined
        ? { registers: remapRegisters(board.style_lock.registers, op, oldTotal) }
        : {}),
    },
    props: board.props.map((prop) => ({
      ...prop,
      state_transitions: remapStateTransitions(prop.state_transitions, op, oldTotal),
    })),
    shots: board.shots.map((shot) => ({
      ...shot,
      grammar: {
        ...shot.grammar,
        thirty_degree_check: mention(shot.grammar.thirty_degree_check),
        cut_in: mention(shot.grammar.cut_in),
        cut_out: mention(shot.grammar.cut_out),
      },
    })),
    audit: board.audit
      ? {
          withholdings: board.audit.withholdings.map(mention),
          visual_rhymes: board.audit.visual_rhymes.map(mention),
          flags_for_review: board.audit.flags_for_review.map(mention),
        }
      : board.audit,
  };
}
