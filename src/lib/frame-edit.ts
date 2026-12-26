/**
 * Editing a rendered frame as a change to the board, not a one-off.
 *
 * A re-render with a variation ("low angle", "tighter") used to change the
 * picture and nothing else: the shot's recorded grammar still said eye-level
 * medium, so the shot list was wrong, the next plain re-render put the old
 * angle back, and nothing checked the new angle against the shots either side.
 * Removing a character from a frame worked the same way — for one render.
 *
 * This file holds the rules for making those edits stick:
 *
 *   - which variations change the recorded grammar, and how
 *   - how a kept variation is written into the prompt
 *   - who and what is in a frame, and how a change to that is stored
 *   - what a change does to the cut on either side
 *
 * Pure: no database, no SDK.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { SHOT_VARIATION_GROUPS } from './shot-variations';
import { isVoiceOnlyCharacter } from './character-identity';

type Shot = ParsedStoryboard['shots'][number];
type Grammar = Shot['grammar'];

// ── Shot sizes ──────────────────────────────────────────────────────────────

/** Widest to tightest. */
export const SCALE_LADDER = ['EWS', 'WS', 'MWS', 'MS', 'MCU', 'CU', 'ECU'] as const;

const SCALE_ALIASES: [RegExp, (typeof SCALE_LADDER)[number]][] = [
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
 * "MS", "Medium shot", "MCU (single)" — so this reads rather than compares.
 */
export function ladderIndex(scale: string): number {
  for (const [pattern, name] of SCALE_ALIASES) {
    if (pattern.test(scale)) return SCALE_LADDER.indexOf(name);
  }
  return -1;
}

// ── Keeping a variation ─────────────────────────────────────────────────────

export type Variation = { id: string; label: string; group: string; prompt: string };

const ALL_VARIATIONS: Variation[] = SHOT_VARIATION_GROUPS.flatMap((group) =>
  group.variations.map((v) => ({ id: v.id, label: v.label, group: group.id, prompt: v.prompt })),
);

export function findVariation(id: string): Variation | null {
  return ALL_VARIATIONS.find((v) => v.id === id) ?? null;
}

/** The IDs of the variations whose prompt text was sent, in the order given. */
export function variationIdsForPrompts(prompts: string[]): string[] {
  return prompts
    .map((prompt) => ALL_VARIATIONS.find((v) => v.prompt === prompt)?.id)
    .filter((id): id is string => Boolean(id));
}

function step(scale: string, by: 1 | -1): string {
  const at = ladderIndex(scale);
  if (at === -1) return scale;
  const next = Math.min(SCALE_LADDER.length - 1, Math.max(0, at + by));
  return SCALE_LADDER[next]!;
}

/** What each camera variation does to the recorded grammar. Others change nothing here. */
const GRAMMAR_EFFECT: Record<string, (g: Grammar) => Partial<Grammar>> = {
  tighter: (g) => ({ scale: step(g.scale, 1) }),
  wider: (g) => ({ scale: step(g.scale, -1) }),
  insert: () => ({ scale: 'Insert (ECU detail)' }),
  xcu: () => ({ scale: 'ECU' }),
  ots: () => ({ scale: 'OTS', triangle_position: 'External reverse (over-the-shoulder)' }),
  dirty_single: () => ({ triangle_position: 'External reverse (dirty single)' }),
  pov: () => ({ scale: 'POV', triangle_position: 'Subjective — on the line of interest' }),
  fisheye: () => ({ lens: 'Fisheye ultra-wide' }),
  three_quarter: () => ({ angle: 'Front three-quarter, eye-level' }),
  low: () => ({ angle: 'Low angle' }),
  high: () => ({ angle: 'High angle' }),
  dutch: (g) => ({ angle: /dutch/i.test(g.angle) ? g.angle : `${g.angle}, Dutch tilt` }),
  overhead: () => ({ angle: "Bird's-eye (overhead)" }),
};

const FIELD_LABEL: Partial<Record<keyof Grammar, string>> = {
  scale: 'Shot size',
  angle: 'Angle',
  lens: 'Lens',
  triangle_position: 'Camera position',
};

/**
 * The grammar a shot should record once these variations are kept, and a
 * plain-language list of what changed. Variations that aren't about the camera
 * (lighting, expression) leave the grammar alone — they live in the prompt.
 */
export function grammarAfterKeeping(
  grammar: Grammar,
  variationIds: string[],
): { grammar: Grammar; changes: string[] } {
  let next = { ...grammar };
  for (const id of variationIds) {
    const effect = GRAMMAR_EFFECT[id];
    if (effect) next = { ...next, ...effect(next) };
  }
  const changes: string[] = [];
  for (const key of Object.keys(FIELD_LABEL) as (keyof Grammar)[]) {
    if (next[key] !== grammar[key]) changes.push(`${FIELD_LABEL[key]}: ${grammar[key]} → ${next[key]}`);
  }
  return { grammar: next, changes };
}

const DIRECTION_PREFIX = 'Direction: ';

/**
 * Writes kept variations into the key frame prompt as a trailing "Direction:"
 * paragraph, so a later plain re-render still asks for them.
 *
 * Keeping is not additive without limit: a newly kept variation replaces one
 * already kept from the same group (a new angle replaces the old angle), and
 * keeping the same thing twice changes nothing.
 */
export function promptAfterKeeping(prompt: string, variationIds: string[]): string {
  const incoming = variationIds
    .map(findVariation)
    .filter((v): v is Variation => v !== null);
  if (incoming.length === 0) return prompt;

  const paragraphs = prompt.trimEnd().split(/\n{2,}/);
  const last = paragraphs[paragraphs.length - 1] ?? '';
  let kept: Variation[] = [];
  if (last.startsWith(DIRECTION_PREFIX)) {
    paragraphs.pop();
    kept = ALL_VARIATIONS.filter((v) => last.includes(v.prompt));
  }

  const incomingGroups = new Set(incoming.map((v) => v.group));
  const incomingIds = new Set(incoming.map((v) => v.id));
  const merged = [
    ...kept.filter((v) => !incomingGroups.has(v.group) && !incomingIds.has(v.id)),
    ...incoming.filter((v, i) => incoming.findIndex((x) => x.id === v.id) === i),
  ];

  return `${paragraphs.join('\n\n')}\n\n${DIRECTION_PREFIX}${merged.map((v) => v.prompt).join(' ')}`;
}

// ── Who and what is in the frame ────────────────────────────────────────────

export type FrameCast = {
  /** Characters physically in frame. */
  characters: string[];
  /** Props in frame. */
  props: string[];
};

/**
 * Who and what a frame is rendered with right now.
 *
 * Props are in every frame unless left out — a hero product rides along on
 * frames that never name it — so "in frame" for a prop means "not excluded".
 */
export function castOf(
  parsed: Pick<ParsedStoryboard, 'characters' | 'props'>,
  shot: Shot,
  excluded: Iterable<string> = [],
): FrameCast {
  const skip = new Set(excluded);
  const nameOf = (id: string) => parsed.characters.find((c) => c.id === id)?.name ?? '';
  return {
    characters: shot.continuity.characters.filter(
      (id) => !skip.has(id) && !isVoiceOnlyCharacter(id, nameOf(id)),
    ),
    props: parsed.props.map((p) => p.id).filter((id) => !skip.has(id)),
  };
}

/**
 * Turns "these characters and props should be in this frame" into what gets
 * stored: the shot's continuity, and the list of entities left out.
 *
 * Characters are a fact about the shot, so they go in its continuity — the
 * shot list, the story-state line and the screen binding all read from there.
 * A prop left out is recorded as an exclusion rather than removed from
 * continuity lists it may never have been in.
 */
export function applyCast(
  parsed: Pick<ParsedStoryboard, 'characters' | 'props'>,
  shot: Shot,
  wanted: FrameCast,
): { continuity: Shot['continuity']; excluded: string[] } {
  const nameOf = (id: string) => parsed.characters.find((c) => c.id === id)?.name ?? '';
  const known = new Set(parsed.characters.map((c) => c.id));
  const wantedCharacters = new Set(wanted.characters.filter((id) => known.has(id)));

  // A voice-over is never in frame and is not offered in the menu, so it is
  // not something this edit can remove.
  const voices = shot.continuity.characters.filter((id) => isVoiceOnlyCharacter(id, nameOf(id)));
  const staying = shot.continuity.characters.filter((id) => wantedCharacters.has(id));
  const joining = parsed.characters
    .map((c) => c.id)
    .filter((id) => wantedCharacters.has(id) && !staying.includes(id) && !voices.includes(id));
  const characters = [...new Set([...staying, ...voices, ...joining])];

  const propIds = parsed.props.map((p) => p.id);
  const wantedProps = new Set(wanted.props.filter((id) => propIds.includes(id)));
  const introduced = shot.continuity.props_introduced.filter((id) => wantedProps.has(id));
  const persisting = shot.continuity.props_persisting.filter(
    (id) => wantedProps.has(id) && !introduced.includes(id),
  );
  const excluded = propIds.filter((id) => !wantedProps.has(id));

  const positions = shot.continuity.screen_positions?.filter((p) => characters.includes(p.entity_id));

  return {
    continuity: {
      ...shot.continuity,
      characters,
      props_introduced: introduced,
      props_persisting: persisting,
      ...(shot.continuity.screen_positions !== undefined
        ? { screen_positions: positions && positions.length > 0 ? positions : null }
        : {}),
    },
    excluded,
  };
}

/** Whether two casts are the same, ignoring order. */
export function sameCast(a: FrameCast, b: FrameCast): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && [...x].sort().join() === [...y].sort().join();
  return same(a.characters, b.characters) && same(a.props, b.props);
}

// ── The cut on either side ──────────────────────────────────────────────────

export type CutNote = {
  kind: 'jump' | 'direction';
  /** The neighbouring shot the note is about. */
  with: number;
  /** A few words, for a frame card. */
  short: string;
  text: string;
};

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The direction of travel a shot records, if it records one unambiguously.
 *
 * Only arrows and "left-to-right" phrasing count. "Frame-left" and
 * "screen-right" describe where someone stands, not which way the action
 * runs, and reading them as direction would flag ordinary two-shots.
 */
function arrow(direction: string): 'left' | 'right' | null {
  const right = /→|left[- ]to[- ]right|\bL-?R\b/i.test(direction);
  const left = /←|right[- ]to[- ]left|\bR-?L\b/i.test(direction);
  if (right === left) return null;
  return right ? 'right' : 'left';
}

function angleFamily(angle: string): string {
  if (/bird|overhead|top[- ]down/i.test(angle)) return 'overhead';
  if (/high/i.test(angle)) return 'high';
  if (/low|worm/i.test(angle)) return 'low';
  if (/dutch|cant/i.test(angle)) return 'dutch';
  if (/three[- ]quarter|3\/4|profile|side/i.test(angle)) return angle.toLowerCase().trim();
  return 'eye';
}

function pairNotes(shot: Shot, other: Shot): CutNote[] {
  // Continuity only binds within a location, and only between shots that
  // share a subject: a cut to a different person is a new set-up by nature.
  if (shot.continuity.location_id !== other.continuity.location_id) return [];
  const shared = shot.continuity.characters.filter((id) => other.continuity.characters.includes(id));
  if (shared.length === 0) return [];

  const notes: CutNote[] = [];
  const a = ladderIndex(shot.grammar.scale);
  const b = ladderIndex(other.grammar.scale);
  const sameSubjects =
    shot.continuity.characters.length === other.continuity.characters.length &&
    shared.length === shot.continuity.characters.length;
  if (
    sameSubjects && a !== -1 && a === b &&
    angleFamily(shot.grammar.angle) === angleFamily(other.grammar.angle) &&
    shot.grammar.triangle_position === other.grammar.triangle_position
  ) {
    notes.push({
      kind: 'jump',
      with: other.shot_number,
      short: `Reads as a jump cut with shot ${pad(other.shot_number)}`,
      text: `Same size and angle as shot ${pad(other.shot_number)} on the same subject — this cut will read as a jump. Change one of them by a full shot size or move the camera at least 30°.`,
    });
  }

  const da = arrow(shot.grammar.screen_direction);
  const db = arrow(other.grammar.screen_direction);
  if (da && db && da !== db) {
    notes.push({
      kind: 'direction',
      with: other.shot_number,
      short: `Screen direction flips against shot ${pad(other.shot_number)}`,
      text: `Screen direction reverses against shot ${pad(other.shot_number)} in the same location. If the camera hasn't crossed the line on purpose, one of them is on the wrong side.`,
    });
  }
  return notes;
}

/**
 * What the recorded grammar says about the cuts into and out of a shot.
 *
 * These are read from the shot list, not from the pictures, so they are a
 * prompt to look rather than a verdict: they catch the edit that makes two
 * neighbouring set-ups identical, or flips a recorded direction.
 */
export function cutNotes(shots: Shot[], shotNumber: number): CutNote[] {
  const ordered = [...shots].sort((x, y) => x.shot_number - y.shot_number);
  const at = ordered.findIndex((s) => s.shot_number === shotNumber);
  if (at === -1) return [];
  const shot = ordered[at]!;
  const notes: CutNote[] = [];
  const previous = ordered[at - 1];
  const following = ordered[at + 1];
  if (previous) notes.push(...pairNotes(shot, previous));
  if (following) notes.push(...pairNotes(shot, following));
  return notes;
}
