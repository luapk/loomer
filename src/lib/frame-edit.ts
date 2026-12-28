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
import { SCALE_LADDER, ladderIndex } from './shot-size';
import { propsInFrame } from './props-in-frame';
import { placesInView, SIZE_STEPS, type SizeStep } from './scale-ledger';

type Shot = ParsedStoryboard['shots'][number];
type Grammar = Shot['grammar'];

// ── Shot sizes ──────────────────────────────────────────────────────────────

/** Widest to tightest. */
export { SCALE_LADDER, ladderIndex };

// ── Keeping a variation ─────────────────────────────────────────────────────

export type Variation = { id: string; label: string; group: string; exclusive: boolean; prompt: string };

const ALL_VARIATIONS: Variation[] = SHOT_VARIATION_GROUPS.flatMap((group) =>
  group.variations.map((v) => ({
    id: v.id, label: v.label, group: group.id, exclusive: group.exclusive, prompt: v.prompt,
  })),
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

// A recorded angle is free text that can say three things at once: how high
// the camera is, which side of the subject it is on, and whether it is tilted.
// The height and side variations each change one of those and leave the others.

type Height = 'eye' | 'low' | 'high' | 'ground' | 'overhead';
type Side = 'front' | 'three-quarter' | 'profile' | 'behind' | null;

const HEIGHT_WORDS: Record<Height, string> = {
  eye: 'eye-level',
  low: 'low angle',
  high: 'high angle',
  ground: "worm's-eye (ground level)",
  overhead: "bird's-eye (overhead)",
};
const SIDE_WORDS: Record<Exclude<Side, null>, string> = {
  front: 'front on',
  'three-quarter': 'front three-quarter',
  profile: 'profile',
  behind: 'from behind',
};

function readAngle(angle: string): { height: Height; side: Side; dutch: boolean } {
  const height: Height =
    /bird|overhead|top[- ]down/i.test(angle) ? 'overhead'
    : /worm|ground[- ]level/i.test(angle) ? 'ground'
    : /high/i.test(angle) ? 'high'
    : /low/i.test(angle) ? 'low'
    : 'eye';
  const side: Side =
    /three[- ]quarter|3\/4/i.test(angle) ? 'three-quarter'
    : /profile|side[- ]on/i.test(angle) ? 'profile'
    : /behind|rear/i.test(angle) ? 'behind'
    : /front(al)?\b|head[- ]on|straight[- ]on/i.test(angle) ? 'front'
    : null;
  return { height, side, dutch: /dutch|cant/i.test(angle) };
}

function writeAngle(a: { height: Height; side: Side; dutch: boolean }): string {
  const parts = [a.side ? SIDE_WORDS[a.side] : null, HEIGHT_WORDS[a.height], a.dutch ? 'Dutch tilt' : null]
    .filter((x): x is string => x !== null);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const heightTo = (height: Height) => (g: Grammar): Partial<Grammar> =>
  ({ angle: writeAngle({ ...readAngle(g.angle), height }) });
const sideTo = (side: Exclude<Side, null>) => (g: Grammar): Partial<Grammar> =>
  ({ angle: writeAngle({ ...readAngle(g.angle), side }) });

/** What each camera variation does to the recorded grammar. Others change nothing here. */
const GRAMMAR_EFFECT: Record<string, (g: Grammar) => Partial<Grammar>> = {
  // Shot size
  tighter: (g) => ({ scale: step(g.scale, 1) }),
  wider: (g) => ({ scale: step(g.scale, -1) }),
  establishing: () => ({ scale: 'EWS' }),
  full: () => ({ scale: 'WS' }),
  cowboy: () => ({ scale: 'MWS' }),
  medium: () => ({ scale: 'MS' }),
  mcu: () => ({ scale: 'MCU' }),
  closeup: () => ({ scale: 'CU' }),
  xcu: () => ({ scale: 'ECU' }),
  insert: () => ({ scale: 'Insert (ECU detail)' }),
  // Coverage
  single: () => ({ triangle_position: 'Internal reverse (clean single)' }),
  two_shot: () => ({ triangle_position: 'Apex (two-shot)' }),
  group: () => ({ triangle_position: 'Apex (group shot)' }),
  ots: () => ({ scale: 'OTS', triangle_position: 'External reverse (over-the-shoulder)' }),
  dirty_single: () => ({ triangle_position: 'External reverse (dirty single)' }),
  pov: () => ({ scale: 'POV', triangle_position: 'Subjective, on the line of interest' }),
  // Camera height and side
  eye_level: heightTo('eye'),
  low: heightTo('low'),
  high: heightTo('high'),
  ground: heightTo('ground'),
  overhead: heightTo('overhead'),
  frontal: sideTo('front'),
  three_quarter: sideTo('three-quarter'),
  profile: sideTo('profile'),
  behind: sideTo('behind'),
  dutch: (g) => ({ angle: /dutch/i.test(g.angle) ? g.angle : `${g.angle}, Dutch tilt` }),
  // Lens
  wide_lens: () => ({ lens: 'Wide (24mm)' }),
  normal_lens: () => ({ lens: 'Normal (50mm)' }),
  long_lens: () => ({ lens: 'Telephoto (135mm)' }),
  macro: () => ({ lens: 'Macro' }),
  fisheye: () => ({ lens: 'Fisheye ultra-wide' }),
};

/** Whether keeping this variation changes what the shot list records about the camera. */
export function movesCamera(id: string): boolean {
  return id in GRAMMAR_EFFECT;
}

/**
 * The selection after clicking a variation in the editor.
 *
 * Clicking a selected one clears it. Clicking one from a group of
 * alternatives swaps out the alternative already chosen, so a frame is never
 * asked to be both a close-up and a wide. Past the limit, a click that would
 * add another is ignored.
 */
export function toggleVariation(selected: string[], id: string, max: number): string[] {
  if (selected.includes(id)) return selected.filter((x) => x !== id);
  const variation = findVariation(id);
  if (!variation) return selected;
  const rest = variation.exclusive
    ? selected.filter((x) => findVariation(x)?.group !== variation.group)
    : selected;
  return rest.length >= max ? selected : [...rest, id];
}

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
 * already kept from the same group of alternatives (a new camera height
 * replaces the old one), and keeping the same thing twice changes nothing.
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
    // Boards kept before the wording lost its dashes still hold the old text.
    const stored = last.replace(/ — /g, ', ');
    kept = ALL_VARIATIONS.filter((v) => stored.includes(v.prompt));
  }

  const incomingGroups = new Set(incoming.filter((v) => v.exclusive).map((v) => v.group));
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
 * A prop is in the cast when the frame shows it (see props-in-frame.ts), not
 * merely because the board has it.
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
    props: propsInFrame(parsed, shot).filter((id) => !skip.has(id)),
  };
}

/**
 * Turns "these characters and props should be in this frame" into what gets
 * stored on the shot.
 *
 * Both are facts about the shot, so both go in its continuity: the characters
 * list, and `props_in_frame`, which from then on is the answer for this frame
 * in place of a reading of its description. What the story carries
 * (`props_persisting`, `props_introduced`) is left alone: taking a prop out of
 * one frame does not take it out of the story.
 *
 * `excluded` is always empty now. It is still returned because a frame may
 * hold prop exclusions from before props were chosen per frame, and saving a
 * cast replaces them.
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

  const wantedProps = new Set(wanted.props);
  const propsInThisFrame = parsed.props.map((p) => p.id).filter((id) => wantedProps.has(id));

  const positions = shot.continuity.screen_positions?.filter((p) => characters.includes(p.entity_id));

  return {
    continuity: {
      ...shot.continuity,
      characters,
      props_in_frame: propsInThisFrame,
      ...(shot.continuity.screen_positions !== undefined
        ? { screen_positions: positions && positions.length > 0 ? positions : null }
        : {}),
    },
    excluded: [],
  };
}

/** Whether two casts are the same, ignoring order. */
export function sameCast(a: FrameCast, b: FrameCast): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && [...x].sort().join() === [...y].sort().join();
  return same(a.characters, b.characters) && same(a.props, b.props);
}

// ── How big things are drawn ───────────────────────────────────────────────

/** A nudge to how big one thing is drawn in one frame, by entity ID. */
export type FrameSizes = Record<string, SizeStep>;

export const SIZE_CHOICES: { step: SizeStep | null; label: string }[] = [
  { step: 'smaller', label: 'Smaller' },
  { step: null, label: 'As written' },
  { step: 'bigger', label: 'Bigger' },
  { step: 'much_bigger', label: 'Much bigger' },
];

/** The size nudges stored on a shot. */
export function sizesOf(shot: Shot): FrameSizes {
  return Object.fromEntries((shot.continuity.size_in_frame ?? []).map(({ entity_id, size }) => [entity_id, size]));
}

/**
 * Everything in a frame whose size can be nudged: the places it shows, the
 * people in it and the props in it. A voice-over has no size.
 */
export function sizeableIn(
  parsed: Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>,
  shot: Shot,
  cast: FrameCast,
): { id: string; name: string; kind: 'location' | 'character' | 'prop' }[] {
  const places = new Set(placesInView(parsed, shot));
  return [
    ...parsed.locations.filter((l) => places.has(l.id)).map((l) => ({ id: l.id, name: l.name, kind: 'location' as const })),
    ...parsed.characters.filter((c) => cast.characters.includes(c.id)).map((c) => ({ id: c.id, name: c.name, kind: 'character' as const })),
    ...parsed.props.filter((p) => cast.props.includes(p.id)).map((p) => ({ id: p.id, name: p.name, kind: 'prop' as const })),
  ];
}

/**
 * Stores size nudges on the shot. Like the cast, they are a fact about this
 * frame and belong in its continuity, so every later render keeps them.
 * Anything not on the board is dropped; none left means the field is cleared.
 */
export function applySizes(
  parsed: Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>,
  shot: Shot,
  wanted: FrameSizes,
): Shot['continuity'] {
  const known = [...parsed.locations, ...parsed.characters, ...parsed.props].map((e) => e.id);
  const kept = known
    .filter((id) => wanted[id] !== undefined && (SIZE_STEPS as readonly string[]).includes(wanted[id]!))
    .map((id) => ({ entity_id: id, size: wanted[id]! }));
  return { ...shot.continuity, size_in_frame: kept.length > 0 ? kept : null };
}

/** Whether two sets of size nudges are the same. */
export function sameSizes(a: FrameSizes, b: FrameSizes): boolean {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.every((key) => a[key] === b[key]);
}

// ── The cast and the words ──────────────────────────────────────────────────

const plainName = (name: string) =>
  (name.split(/\s[—–]\s/)[0] ?? name).replace(/\([^)]*\)/g, ' ').replace(/^the\s+/i, '').trim().toLowerCase();

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where a change of cast and the prompt text have come apart.
 *
 * The cast menu decides which reference stills are attached; the prompt is
 * still the description the picture is drawn from. Take someone out of the
 * cast while the prompt goes on naming them and the model may draw them
 * anyway, without their still. Add someone or something the prompt never
 * mentions and the model has a picture but nowhere to put it.
 *
 * Only looks at what this edit changed, and only reports: rewriting the
 * user's words for them is not this function's job.
 *
 * @returns display names. `stillNamed`: taken out but still in the text.
 *          `notNamed`: added but absent from the text. That goes for props
 *          too: a reference still is no longer taken as a request to draw
 *          the thing, so a prop the words never place is likely to be left out.
 */
export function castPromptGaps(
  prompt: string,
  parsed: Pick<ParsedStoryboard, 'characters' | 'props'>,
  before: FrameCast,
  after: FrameCast,
): { stillNamed: string[]; notNamed: string[] } {
  const entities = [...parsed.characters, ...parsed.props]
    .map((e) => ({ id: e.id, name: e.name, plain: plainName(e.name) }))
    .filter((e) => e.plain.length > 0);
  const text = prompt.toLowerCase();

  // "Man" must not be found inside "Headband Man": look for a name only in
  // the text left once every longer name containing it has been taken out.
  const named = (entity: (typeof entities)[number]) => {
    let rest = text;
    for (const other of entities) {
      if (other.id !== entity.id && other.plain.length > entity.plain.length && other.plain.includes(entity.plain)) {
        rest = rest.split(other.plain).join(' ');
      }
    }
    return new RegExp(`(^|[^a-z0-9])${escapeRegExp(entity.plain)}([^a-z0-9]|$)`).test(rest);
  };

  const display = (name: string) => (name.split(/\s[—–]\s/)[0] ?? name).trim();
  const was = new Set([...before.characters, ...before.props]);
  const is = new Set([...after.characters, ...after.props]);

  return {
    stillNamed: entities.filter((e) => was.has(e.id) && !is.has(e.id) && named(e)).map((e) => display(e.name)),
    notNamed: entities
      .filter((e) => is.has(e.id) && !was.has(e.id) && !named(e))
      .map((e) => display(e.name)),
  };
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
  const { height, side, dutch } = readAngle(angle);
  return `${height}/${side ?? ''}/${dutch ? 'dutch' : ''}`;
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
      text: `Same size and angle as shot ${pad(other.shot_number)} on the same subject, so this cut will read as a jump. Change one of them by a full shot size or move the camera at least 30°.`,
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
