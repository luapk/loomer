/**
 * How big things really are.
 *
 * A reference still shows what something looks like and nothing about its
 * size: a 20 metre sculpture and a 5 cm match each fill their own square
 * canvas. With several attached, the image model sizes them by guesswork, so a
 * building-sized hand came back as a tabletop ornament beside a face.
 *
 * The Bible states the sizes. This module carries them into each frame.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { isVoiceOnlyCharacter } from './character-identity';
import { propsInFrame } from './props-in-frame';
import { referenceBases, TIMES_OF_DAY } from './reference-rules';
import { buildIndirectBlock, seenIndirectly } from './seen-indirectly';
import { isTightFraming, ladderIndex } from './shot-size';

type Shot = ParsedStoryboard['shots'][number];
type Kind = 'character' | 'location' | 'prop';
type Sized = { name: string; full_description: string; real_size?: string | null };

const UNIT =
  '(?:km|cm|mm|m|kilometres?|kilometers?|metres?|meters?|centimetres?|centimeters?|millimetres?|millimeters?|feet|foot|ft|inch(?:es)?|storeys?|stories|floors?)';
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, hundred: 100,
};

/** A number and a unit of length: "20 metres", "2.5m", "160cm", "fifteen storeys". */
const MEASURE = new RegExp(
  `\\b(\\d+(?:[.,]\\d+)?|${Object.keys(NUMBER_WORDS).join('|')})[\\s-]?(${UNIT})\\b`,
  'gi',
);

const METRES_PER: [RegExp, number][] = [
  [/^(?:km|kilomet)/i, 1000],
  [/^(?:cm|centimet)/i, 0.01],
  [/^(?:mm|millimet)/i, 0.001],
  [/^(?:m|met)/i, 1],
  [/^(?:feet|foot|ft)/i, 0.3048],
  [/^inch/i, 0.0254],
  [/^(?:storey|stories|floor)/i, 3],
];

/** "20cm above the skin" says where something is, not how big it is. */
const A_POSITION = /^\s*(?:above|below|beneath|apart|away|behind|off|in front)\b/i;

const COMPARISON =
  /\b(?:size of an?|as (?:tall|big|large|small|wide|long|high) as|(?:comes|reaches|rises|stands) (?:up )?to (?:the |his |her |their |[\w.]+['’]s )?(?:shoulders?|waist|knees?|hips?|chest|chin|elbows?)|(?:twice|half|three times|ten times) (?:the|as)|life-?sized?|palm-?sized?|hand-?sized?|fist-?sized?|pocket-?sized?|thumb-?sized?|human-?scaled?|towers? over|dwarfs?|(?:taller|shorter|larger|smaller|bigger|wider) than|storeys? (?:tall|high)|fits in (?:a|the|one|her|his) (?:hand|palm|pocket))\b/i;

/** Lens and exposure numbers look like measurements and are not sizes. */
const NOT_A_SIZE = /\blens\b|\bf\/\d|\bfocal\b|\bfull-frame\b|\banamorphic\b|\bfps\b/i;

/**
 * A person's entry is full of small measurements that are not their size: the
 * height of a letter on a patch, how far a hem sits above the navel. Only a
 * sentence about how they stand counts.
 */
const ABOUT_STATURE = /\b(?:tall|height|standing|stands|comes (?:up )?to|reaches|stature|towers?|shorter than|taller than|size of)\b/i;

/** Field labels that say nothing once the line is lifted out of its entry. */
const BARE_LABEL = /^(?:DESCRIPTION|PLACE|TYPE|NAME|LOOK|BUILD|SPECIES|SCALE|SIZE)\s*:\s*/i;

const ADULT_METRES = 1.7;
const MAX_CHARS = 320;

/** Every measurement of size in a sentence, in metres, with where it sits. */
function sizesIn(sentence: string): { metres: number; end: number }[] {
  const found: { metres: number; end: number }[] = [];
  for (const match of sentence.matchAll(MEASURE)) {
    const end = match.index! + match[0].length;
    if (A_POSITION.test(sentence.slice(end))) continue;
    const raw = match[1]!.toLowerCase();
    const value = NUMBER_WORDS[raw] ?? Number(raw.replace(',', '.'));
    const perUnit = METRES_PER.find(([pattern]) => pattern.test(match[2]!))?.[1];
    if (Number.isFinite(value) && perUnit) found.push({ metres: value * perUnit, end });
  }
  return found;
}

/**
 * Puts a human yardstick beside every large measurement: "20 metres (about 12
 * times the height of a standing adult)". An image model can draw twelve
 * people standing on one another's shoulders; it mostly cannot draw "20 m".
 */
export function withComparisons(text: string): string {
  const sizes = sizesIn(text).filter((size) => size.metres >= 5).sort((x, y) => y.end - x.end);
  let out = text;
  for (const { metres, end } of sizes) {
    const times = Math.round(metres / ADULT_METRES);
    out = `${out.slice(0, end)} (about ${times} times the height of a standing adult)${out.slice(end)}`;
  }
  return out;
}

/**
 * The sentences of a Bible entry that state its size, or null when it gives
 * none. The largest measurements win, because an entry's own size is nearly
 * always bigger than the sizes of its parts.
 */
export function sizeFromDescription(
  description: string | null | undefined,
  kind: Kind = 'prop',
): string | null {
  // A board saved before an entity had a description must not break a render.
  const sentences = (description ?? '')
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim().replace(BARE_LABEL, ''))
    .filter(Boolean);

  const candidates = sentences
    .map((sentence, at) => {
      if (NOT_A_SIZE.test(sentence)) return null;
      const sizes = sizesIn(sentence);
      if (sizes.length === 0 && !COMPARISON.test(sentence)) return null;
      if (kind === 'character' && !ABOUT_STATURE.test(sentence)) return null;
      return { sentence, at, largest: Math.max(0, ...sizes.map((size) => size.metres)) };
    })
    .filter((c): c is { sentence: string; at: number; largest: number } => c !== null);

  const kept = [...candidates]
    .sort((x, y) => y.largest - x.largest || x.at - y.at)
    .slice(0, kind === 'location' ? 3 : 2)
    .sort((x, y) => x.at - y.at)
    .map((c) => (c.sentence.length > MAX_CHARS / 2 ? `${c.sentence.slice(0, MAX_CHARS / 2).trimEnd()}…` : c.sentence));

  return kept.length > 0 ? kept.join(' ') : null;
}

/** The size line for one entity, or null when nothing is known. */
export function sizeOf(entity: Sized, kind: Kind = 'prop'): string | null {
  const stated = entity.real_size?.trim();
  if (stated) return stated;
  const found = sizeFromDescription(entity.full_description, kind);
  return found ? withComparisons(found) : null;
}

const displayName = (name: string) => (name.split(/\s[—–]\s/)[0] ?? name).trim();

// ── Proportions ─────────────────────────────────────────────────────────────

/** A line that sizes one part of a place ("LANTERNS: … at 8 metres"), not the place. */
const PART_LABEL = /^[A-Z][A-Z0-9 /&'-]{2,}:/;

/** "High above the plaza, approximately 15 storeys" says where, not how big. */
const WHERE_NOT_HOW_BIG = /\b(?:high above|above the|below the|storeys? up|floors? up|up from|away from|distance)\b/i;

/**
 * One number for how big something is, in metres, or null when the Bible
 * gives none that can be trusted as the size of the whole thing.
 */
export function metresOf(entity: Sized, kind: Kind): number | null {
  const largest = (text: string) => Math.max(0, ...sizesIn(text).map((size) => size.metres));

  if (kind === 'character') {
    const line = entity.real_size?.trim() || sizeFromDescription(entity.full_description, 'character') || '';
    const heights = sizesIn(line).map((size) => size.metres).filter((m) => m >= 0.4 && m <= 3);
    return heights.length > 0 ? Math.max(...heights) : ADULT_METRES;
  }

  const stated = entity.real_size?.trim();
  if (stated) return largest(stated) || null;

  if (kind === 'prop') {
    const line = sizeFromDescription(entity.full_description, 'prop');
    return line ? largest(line) || null : null;
  }

  // A place is mostly sizes of its parts. Only an unlabelled sentence about
  // the thing itself counts: "The scale is several storeys, about 20 metres".
  const metres = (entity.full_description ?? '')
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((sentence) => sentence.trim().replace(BARE_LABEL, ''))
    .filter((sentence) => sentence && !PART_LABEL.test(sentence) && !WHERE_NOT_HOW_BIG.test(sentence) && !NOT_A_SIZE.test(sentence))
    .map(largest);
  const found = Math.max(0, ...metres);
  return found > 0 ? found : null;
}

const formatMetres = (m: number) =>
  m >= 1 ? `${Math.round(m * 10) / 10} m` : m >= 0.01 ? `${Math.round(m * 100)} cm` : `${Math.round(m * 1000)} mm`;

const NTHS = ['', '', 'half', 'a third', 'a quarter', 'one fifth', 'one sixth', 'one seventh', 'one eighth', 'one ninth', 'one tenth', 'one eleventh', 'one twelfth'];

/** "about one twelfth the size of", for something `ratio` times smaller. */
export function fractionOf(ratio: number): string {
  if (ratio < 1.3) return 'about the same size as';
  if (ratio < 1.75) return 'about two thirds the size of';
  const n = Math.round(ratio);
  if (n <= 12) return `about ${NTHS[n]} the size of`;
  if (n <= 60) return `about 1/${n} the size of`;
  const magnitude = 10 ** Math.floor(Math.log10(n));
  return `tiny against (about 1/${Math.round(n / magnitude) * magnitude} of)`;
}

type Rung = { name: string; metres: number; person: boolean; /** Where the people are, not seen across town. */ near?: boolean };

/**
 * Sizes as proportions between the things in one frame.
 *
 * "20 metres" alone did not hold: a twenty metre sculpture came back three
 * times the height of the woman in front of it. An image model draws
 * relations between things far more reliably than it draws measurements, so
 * the frame is told the relation: she is one twelfth of it.
 *
 * Only when something in the frame is much bigger than a person. People among
 * ordinary things need no ladder.
 */
export function buildProportions(rungs: Rung[], framing: 'wide' | 'tight' | 'between' = 'between'): string {
  const ordered = [...rungs].sort((x, y) => y.metres - x.metres);
  const top = ordered[0];
  const smallest = ordered[ordered.length - 1];
  if (!top || !smallest || ordered.length < 2 || top.person || top.metres < 4 || top.metres / smallest.metres < 2) return '';

  const lines = ordered.map((rung, at) =>
    at === 0
      ? `- ${rung.name}: about ${formatMetres(rung.metres)}. The largest thing here.`
      : `- ${rung.name}: ${rung.person ? 'stands ' : ''}about ${formatMetres(rung.metres)}, ${fractionOf(top.metres / rung.metres)} ${top.name}.`,
  );

  // Said in real sizes, not sizes on screen: someone near the camera can
  // fill the frame in front of something vast and far away.
  const people = ordered.filter((rung) => rung.person);
  const person = people[0];
  const dwarfed =
    // In a close-up of a boot or a face the giant is mostly out of frame.
    person && framing !== 'tight' && top.metres / person.metres >= 3
      ? ` ${people.map((p) => p.name).join(' and ')} ${people.length > 1 ? 'are' : 'is'} far smaller than ${top.name}: ` +
        `standing beside it, ${fractionOf(top.metres / person.metres)} it. Never draw ${top.name} as though it were ` +
        'only a few times the height of a person. A reference picture of a person shows who they are, not how large they appear.' +
        // A wide shot of someone at the foot of something vast is a shot of
        // the vast thing. Not when it is a landmark seen from somewhere else.
        (framing === 'wide' && top.near
          ? ` This is a wide shot, so frame for ${top.name} and let ${people.map((p) => p.name).join(' and ')} be as small ` +
            'as that makes them, unless the description shows only part of it.'
          : '')
      : '';

  return (
    'PROPORTIONS IN THIS FRAME (work these out before drawing. They are real sizes and hold at every camera distance):\n' +
    `${lines.join('\n')}\n` +
    `Draw each thing at this size relative to the others.${dwarfed}`
  );
}

// ── Size notes from the frame editor ────────────────────────────────────────

export const SIZE_STEPS = ['smaller', 'bigger', 'much_bigger'] as const;
export type SizeStep = (typeof SIZE_STEPS)[number];

const SIZE_NOTE: Record<SizeStep, (name: string) => string> = {
  smaller: (name) => `Draw ${name} clearly smaller in this frame: about half the size it would otherwise be.`,
  bigger: (name) => `Draw ${name} clearly bigger in this frame: about one and a half times the size it would otherwise be.`,
  much_bigger: (name) =>
    `Draw ${name} far bigger in this frame: at least twice the size it would otherwise be, dominating what is around it.`,
};

/**
 * The places a frame shows: where the shot is set, and any landmark with its
 * own Bible entry that the description names.
 *
 * A statue within a plaza is not the shot's location, but a frame that names
 * it shows it. In a tight frame only a place bound to this one counts, so that
 * "her right hand" does not summon a twenty metre hand from across town.
 */
export function placesInView(
  parsed: Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>,
  shot: Shot,
  prompt?: string,
): string[] {
  const text = (prompt ?? shot.key_frame_prompt).toLowerCase();
  const bases = referenceBases(parsed);
  const here = shot.continuity.location_id;
  const tight = isTightFraming(shot.grammar.scale);
  const named = (id: string) => {
    const words = id.replace(/^LOC-/, '').split('-').filter((w) => !TIMES_OF_DAY.has(w)).map((w) => w.toLowerCase());
    if (words.length === 0 || !words.every((w) => new RegExp(`\\b${w}s?\\b`).test(text))) return false;
    return !tight || bases[id] === here || bases[here] === id;
  };
  return parsed.locations.map((l) => l.id).filter((id) => id === here || named(id));
}

/**
 * The block that tells the image model how big everything in this frame is.
 * Empty when no entity in frame has a stated size: an adult among ordinary
 * things needs no ledger.
 *
 * @param options.excluded entities deliberately left out of this render
 * @param options.prompt   the frame description, when it differs from the stored one
 */
export function buildScaleBlock(
  parsed: Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>,
  shot: Shot,
  options: { excluded?: Iterable<string>; prompt?: string } = {},
): string {
  const skip = new Set(options.excluded ?? []);
  const description = options.prompt ?? shot.key_frame_prompt;
  const shown = propsInFrame(parsed, shot, options.prompt);
  // A prop that is only a reflection has no size in this frame to hold.
  const indirect = seenIndirectly(parsed, shown, description);
  const props = new Set(shown.filter((id) => !indirect[id]));

  const bases = referenceBases(parsed);
  const here = shot.continuity.location_id;
  const tight = isTightFraming(shot.grammar.scale);
  const places = new Set(placesInView(parsed, shot, options.prompt));

  const inFrame: { entity: Sized & { id: string }; kind: Kind }[] = [
    ...parsed.characters
      .filter((c) => shot.continuity.characters.includes(c.id) && !isVoiceOnlyCharacter(c.id, c.name) && !skip.has(c.id))
      .map((entity) => ({ entity, kind: 'character' as const })),
    ...parsed.locations
      .filter((l) => !skip.has(l.id) && places.has(l.id))
      .map((entity) => ({ entity, kind: 'location' as const })),
    ...parsed.props
      .filter((p) => props.has(p.id) && !skip.has(p.id))
      .map((entity) => ({ entity, kind: 'prop' as const })),
  ];

  // The same thing in another state (a ship drawn in light, then solid) is the
  // same size, and the Bible usually says so only once. Not for places: a
  // street linked to the plaza it opens off is a different place.
  const kinOf = (id: string) => {
    const root = bases[id] ?? id;
    return [...parsed.characters, ...parsed.props].filter((e) => e.id !== id && (e.id === root || bases[e.id] === root));
  };
  const sizeFor = (entity: Sized & { id: string }, kind: Kind): string | null => {
    const own = sizeOf(entity, kind);
    if (own || kind === 'location') return own;
    for (const kin of kinOf(entity.id)) {
      const theirs = sizeOf(kin, kind);
      if (theirs) return `The same size as ${displayName(kin.name)}. ${theirs}`;
    }
    return null;
  };
  const metresFor = (entity: Sized & { id: string }, kind: Kind): number | null => {
    const own = metresOf(entity, kind);
    if (kind !== 'prop' || own !== null) return own;
    for (const kin of kinOf(entity.id)) {
      const theirs = metresOf(kin, kind);
      if (theirs !== null) return theirs;
    }
    return null;
  };

  const lines = inFrame
    .map(({ entity, kind }) => ({ name: displayName(entity.name), size: sizeFor(entity, kind) }))
    .filter((line): line is { name: string; size: string } => line.size !== null)
    .map(({ name, size }) => `- ${name}: ${size.replace(/\s*[.;]$/, '')}.`);

  const peopleHere = inFrame.filter(({ kind }) => kind === 'character').length;
  const sizes =
    lines.length === 0
      ? ''
      : 'REAL SIZES (authoritative. A reference picture shows what something looks like and says ' +
        'nothing about how big it is; these do):\n' +
        `${lines.join('\n')}\n` +
        'A standing adult is about 1.7 m tall. Where any of these is in the frame, draw it at this ' +
        'size relative to the people and things around it, and let the camera distance decide how ' +
        'large it appears. Something far bigger than a person stays far bigger in a close shot ' +
        'too: only the part of it that fits is in frame.' +
        (peopleHere > 1
          ? ' A difference in height between the people holds in every frame, wide shots and back views included.'
          : '');

  const rungs: Rung[] = inFrame
    .flatMap(({ entity, kind }) => {
      const metres = metresFor(entity, kind);
      if (metres === null) return [];
      const near = kind !== 'location' || entity.id === here || bases[entity.id] === here || bases[here] === entity.id;
      return [{ name: displayName(entity.name), metres, person: kind === 'character', near }];
    });
  const scaleAt = ladderIndex(shot.grammar.scale);
  const proportions = buildProportions(rungs, tight ? 'tight' : scaleAt === 0 || scaleAt === 1 ? 'wide' : 'between');

  const seenAtOneRemove = buildIndirectBlock(
    parsed.props
      .filter((p) => indirect[p.id] && !skip.has(p.id))
      .map((p) => ({ name: displayName(p.name), view: indirect[p.id]! })),
  );

  const everything = [...parsed.characters, ...parsed.locations, ...parsed.props];
  // A note about something since taken out of the frame says nothing.
  const shownIds = new Set(inFrame.map(({ entity }) => entity.id));
  const notes = (shot.continuity.size_in_frame ?? [])
    .map(({ entity_id, size }) => ({ entity: everything.find((e) => e.id === entity_id), size }))
    .filter((note): note is { entity: (typeof everything)[number]; size: SizeStep } =>
      note.entity !== undefined && shownIds.has(note.entity.id))
    .map(({ entity, size }) => `- ${SIZE_NOTE[size](displayName(entity.name))}`);
  const sizeNotes =
    notes.length === 0
      ? ''
      : `SIZE NOTES FROM THE DIRECTOR (these win wherever they differ from the sizes above):\n${notes.join('\n')}`;

  return [sizes, proportions, seenAtOneRemove, sizeNotes].filter(Boolean).join('\n\n');
}
