/**
 * Reading a prop's `state_transitions`: which condition it is in at which shot.
 * Kept apart from shot-state.ts so that deciding what is in frame can ask
 * about a prop's state without the two modules importing each other.
 */

export type StateSegment = {
  /** Inclusive shot range this state covers. */
  from: number;
  to: number;
  /** The condition, as written in the Bible. */
  text: string;
};

/**
 * Splits a `state_transitions` string into shot-ranged segments.
 *
 * Handles the shapes the skill actually writes:
 *   "Shots 01-07: airborne and taut. Shot 08: plummets. Shots 10-14: sodden."
 *   "Shots 1–7: ... Shot 8: ..."
 */
export function parseStateTransitions(text: string | null | undefined): StateSegment[] {
  if (!text) return [];

  const header = /\bShots?\s+(\d{1,3})\s*(?:[-–—]\s*(\d{1,3}))?\s*:/gi;
  const heads: { from: number; to: number; start: number; end: number }[] = [];

  let match: RegExpExecArray | null;
  while ((match = header.exec(text)) !== null) {
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) continue;
    heads.push({ from, to, start: match.index, end: match.index + match[0].length });
  }

  return heads
    .map((head, i) => {
      const stop = heads[i + 1]?.start ?? text.length;
      const body = text.slice(head.end, stop).trim().replace(/[.;,]\s*$/, '');
      return { from: head.from, to: head.to, text: body };
    })
    .filter((s) => s.text.length > 0);
}

/** The condition a prop is in at a given shot, or null if unstated. */
export function stateForShot(
  transitions: string | null | undefined,
  shotNumber: number,
): string | null {
  const segments = parseStateTransitions(transitions);
  // Narrowest matching range wins, so a single-shot beat overrides the arc
  // it sits inside.
  const matches = segments.filter((s) => shotNumber >= s.from && shotNumber <= s.to);
  if (matches.length === 0) return null;
  const best = matches.reduce((narrowest, candidate) =>
    candidate.to - candidate.from < narrowest.to - narrowest.from ? candidate : narrowest,
  );
  return best.text;
}
