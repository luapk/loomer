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
import { isTightFraming } from './shot-size';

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
  const props = new Set(propsInFrame(parsed, shot, options.prompt));

  // A landmark with its own Bible entry (a statue within a plaza) is not the
  // shot's location, but a frame that names it shows it. In a tight frame
  // only a place bound to this one counts, so that "her right hand" does not
  // summon a twenty metre hand from across town.
  const text = (options.prompt ?? shot.key_frame_prompt).toLowerCase();
  const bases = referenceBases(parsed);
  const here = shot.continuity.location_id;
  const tight = isTightFraming(shot.grammar.scale);
  const alsoInView = (id: string) => {
    const words = id.replace(/^LOC-/, '').split('-').filter((w) => !TIMES_OF_DAY.has(w)).map((w) => w.toLowerCase());
    if (words.length === 0 || !words.every((w) => new RegExp(`\\b${w}s?\\b`).test(text))) return false;
    return !tight || bases[id] === here || bases[here] === id;
  };

  const inFrame: { entity: Sized; kind: Kind }[] = [
    ...parsed.characters
      .filter((c) => shot.continuity.characters.includes(c.id) && !isVoiceOnlyCharacter(c.id, c.name) && !skip.has(c.id))
      .map((entity) => ({ entity, kind: 'character' as const })),
    ...parsed.locations
      .filter((l) => !skip.has(l.id) && (l.id === shot.continuity.location_id || alsoInView(l.id)))
      .map((entity) => ({ entity, kind: 'location' as const })),
    ...parsed.props
      .filter((p) => props.has(p.id) && !skip.has(p.id))
      .map((entity) => ({ entity, kind: 'prop' as const })),
  ];

  const lines = inFrame
    .map(({ entity, kind }) => ({ name: displayName(entity.name), size: sizeOf(entity, kind) }))
    .filter((line): line is { name: string; size: string } => line.size !== null)
    .map(({ name, size }) => `- ${name}: ${size.replace(/\s*[.;]$/, '')}.`);

  if (lines.length === 0) return '';

  return (
    'REAL SIZES (authoritative. A reference picture shows what something looks like and says ' +
    'nothing about how big it is; these do):\n' +
    `${lines.join('\n')}\n` +
    'A standing adult is about 1.7 m tall. Where any of these is in the frame, draw it at this ' +
    'size relative to the people and things around it, and let the camera distance decide how ' +
    'large it appears. Something far bigger than a person stays far bigger in a close shot ' +
    'too: only the part of it that fits is in frame.'
  );
}
