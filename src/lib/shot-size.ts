/**
 * Shot sizes: where each sits on the ladder, and what it means for how much
 * of the frame the subject fills.
 *
 * The shot list stores a trade abbreviation (WS, MCU, ECU). To an image model
 * that is a weak token: with reference pictures attached it frames whatever
 * the references show, so an "ECU" of a fuse came back as a wide of a statue.
 * A sentence about what fills the frame is something it follows.
 */

export const SCALE_LADDER = ['EWS', 'WS', 'MWS', 'MS', 'MCU', 'CU', 'ECU'] as const;
export type LadderScale = (typeof SCALE_LADDER)[number];

const SCALE_ALIASES: [RegExp, LadderScale][] = [
  [/\b(EWS|ELS|XWS|XLS)\b|extreme (wide|long)/i, 'EWS'],
  [/\b(ECU|XCU|BCU)\b|extreme close/i, 'ECU'],
  [/\b(MCU)\b|medium close/i, 'MCU'],
  [/\b(MWS|MLS)\b|medium (wide|long)|cowboy/i, 'MWS'],
  [/\b(WS|LS|FS)\b|\bwide\b|\blong shot\b|full shot|establishing/i, 'WS'],
  [/\b(CU)\b|close[- ]up|\bclose\b/i, 'CU'],
  [/\b(MS)\b|\bmedium\b|\bmid\b/i, 'MS'],
];

/**
 * Where a recorded scale sits on the ladder, or -1 for sizes that aren't a
 * point on it (OTS, POV, an insert). Scales are free text from the parser —
 * "MCU", "Medium close-up", "WS (establishing)" all have to land.
 */
export function ladderIndex(scale: string): number {
  for (const [pattern, name] of SCALE_ALIASES) {
    if (pattern.test(scale)) return SCALE_LADDER.indexOf(name);
  }
  return -1;
}

const isInsert = (scale: string) => /\binsert\b|\bmacro\b|\bdetail\b/i.test(scale);

/** A frame tight enough that the setting is mostly out of it. */
export function isTightFraming(scale: string): boolean {
  return isInsert(scale) || ladderIndex(scale) >= SCALE_LADDER.indexOf('MCU');
}

const FRAMING: Record<LadderScale, { name: string; fills: string }> = {
  EWS: {
    name: 'Extreme wide shot',
    fills: 'The setting dominates the frame. Any person is tiny, well under a fifth of the frame height, and the largest structures are seen whole.',
  },
  WS: {
    name: 'Wide shot',
    fills: 'People are seen whole, head to toe, and the setting around and above them is the larger part of the picture. How small a person is depends on what else the frame has to hold: beside something far bigger than they are, they are small.',
  },
  MWS: {
    name: 'Medium wide shot',
    fills: 'People are framed from about the knees up, with the setting still readable around them.',
  },
  MS: {
    name: 'Medium shot',
    fills: 'The subject is framed from about the waist up.',
  },
  MCU: {
    name: 'Medium close-up',
    fills: 'The subject is framed from the chest up. Head and shoulders fill most of the frame and the setting is a soft backdrop.',
  },
  CU: {
    name: 'Close-up',
    fills: 'The face, or the one object the description names, fills the frame. Very little of the setting is visible.',
  },
  ECU: {
    name: 'Extreme close-up',
    fills: 'One small detail fills the entire frame: eyes, a hand, a part of an object. The whole person or whole object does not fit in frame, and the wider setting is out of frame.',
  },
};

/**
 * The shot size in words, with what it means for the frame. Null for a size
 * that is not a point on the ladder and not an insert.
 */
export function framingOf(scale: string | undefined): { name: string; fills: string } | null {
  if (!scale) return null;
  if (isInsert(scale)) {
    return {
      name: 'Insert',
      fills: 'One object or detail fills the frame. Its surroundings are cropped out.',
    };
  }
  const at = ladderIndex(scale);
  return at === -1 ? null : FRAMING[SCALE_LADDER[at]!];
}
