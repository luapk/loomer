/**
 * Rules for making reference stills that the frames can rely on.
 *
 * Two things went wrong on a real board. A brass orb's still came back with a
 * word embossed on it that nobody wrote, and every frame then carried the
 * word. And entities that are one thing in the story were each drawn from
 * their own text with nothing connecting them: a ship's wireframe state and
 * its solid state were two different ships, and a street "off the plaza" was
 * another town.
 *
 * Pure: no SDK, no database.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { isVoiceOnlyCharacter } from './character-identity';

/** Appended to every reference-still prompt. */
export const PLAIN_SURFACES_RULE =
  'Lettering, numerals, logos, engraving, embossing and signage appear ONLY where the description ' +
  'below spells out the exact text. Every other surface of the subject stays plain and unmarked.';

/** Introduces the picture of the entity this one has to match. */
export function sameSubjectNote(baseName: string): string {
  return (
    `[SAME SUBJECT: The picture below shows ${baseName}. What you are drawing now is that same ` +
    'thing, person or place in another state, guise, time or view. Wherever the two overlap, keep ' +
    'the design identical: the same shape, proportions, structure, architecture, materials, ' +
    'markings and palette. Change only what the description below changes. Take the framing, ' +
    'lighting and background from the description, not from this picture.]'
  );
}

/**
 * Introduces the picture of a place that the one being drawn adjoins or sits
 * inside. A street "off the plaza" is not the plaza again, so "keep the design
 * identical wherever the two overlap" gave the model nothing to hold: nothing
 * overlapped, and the street came back as another town in another century.
 */
export function sameWorldNote(baseName: string): string {
  return (
    `[SAME WORLD: The picture below shows ${baseName}. The place you are drawing now is part of it or ` +
    'opens straight off it, on the same night in the same city. Build it from the same things: the ' +
    'same architecture, period and building materials, the same paving, the same street furniture and ' +
    'kinds of light source, the same weather and palette. Someone cutting from one to the other must ' +
    'believe they are a few steps apart. Take what is in view and how it is framed from the description.]'
  );
}

/**
 * The note to put with a base picture: the same thing in another state, or,
 * for two places that are not one place at different hours, the same world.
 */
export function baseNote(derivedId: string, baseId: string, baseName: string): string {
  const places = derivedId.startsWith('LOC-') && baseId.startsWith('LOC-');
  const sameSpot = placeStem(derivedId) !== null && placeStem(derivedId) === placeStem(baseId);
  return places && !sameSpot ? sameWorldNote(baseName) : sameSubjectNote(baseName);
}

/** Closes every reference-still prompt: the last thing read is what is held. */
export const PLAIN_SURFACES_REPRISE =
  'Before you finish: the picture carries no words, letters, numerals, logos or engraved names anywhere, ' +
  'except text the description above spells out. A globe, sign, plaque or label with no text given stays blank.';

type Kind = 'character' | 'location' | 'prop';
type Linkable = { id: string; name: string; kind: Kind; text: string; basedOn: string | null };

export const TIMES_OF_DAY = new Set([
  'DAWN', 'SUNRISE', 'MORNING', 'DAY', 'NOON', 'MIDDAY', 'AFTERNOON', 'GOLDEN', 'SUNSET', 'DUSK',
  'EVENING', 'NIGHT', 'MIDNIGHT', 'TWILIGHT',
]);

/** "The Stormcunt (wireframe) — white lines" → "the stormcunt". */
const plainName = (name: string) =>
  (name.split(/\s[—–]\s/)[0] ?? name).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** Whether two texts hold the same clause of some length, word for word. */
function sharesAPassage(a: string, b: string): boolean {
  const other = b.toLowerCase();
  return a
    .toLowerCase()
    .split(/[.;\n]+/)
    .map((clause) => clause.trim())
    .some((clause) => clause.length >= 30 && other.includes(clause));
}

/**
 * PROP-SHIP-WIREFRAME and PROP-SHIP-SOLID: IDs alike up to the last part,
 * where one entry's text names the other's last part ("the same form as the
 * wireframe"). The shared ID alone is not enough: PROP-BRASS-ORB and
 * PROP-BRASS-KEY share an adjective, not an identity.
 */
function sameFamily(a: Linkable, b: Linkable): boolean {
  const pa = a.id.split('-');
  const pb = b.id.split('-');
  if (pa.length < 3 || pa.length !== pb.length) return false;
  if (pa.slice(0, -1).join('-') !== pb.slice(0, -1).join('-')) return false;
  const names = (text: string, word: string) => new RegExp(`\\b${word}\\b`, 'i').test(text);
  return names(b.text, pa[pa.length - 1]!) || names(a.text, pb[pb.length - 1]!);
}

/** LOC-PIER-AFTERNOON → LOC-PIER, when the last part is a time of day. */
function placeStem(id: string): string | null {
  const parts = id.split('-');
  return parts.length >= 3 && TIMES_OF_DAY.has(parts[parts.length - 1]!) ? parts.slice(0, -1).join('-') : null;
}

/**
 * Which entities must be drawn to match another, as derived ID → base ID.
 * Only entities that get a still at all appear on either side.
 *
 * In order of trust:
 * 1. `based_on`, which the parser records from the Bible.
 * 2. One entry naming another's ID in its own text ("Same ship as PROP-X").
 * 3. The same name once any bracketed qualifier is set aside. For characters
 *    the two must also share a passage of description word for word, which
 *    is how two guises of one performer are written.
 * 4. IDs alike up to the last part, where one entry's text names the other's
 *    last part (PROP-SHIP-WIREFRAME, PROP-SHIP-SOLID "the same form as the
 *    wireframe").
 * 5. Locations that differ only by time of day (LOC-PIER-DAY, LOC-PIER-NIGHT).
 *
 * For 2 to 5 the entry that comes first in the Bible is the base. Chains are
 * flattened, so everything in a family is drawn from one picture.
 */
export function referenceBases(
  parsed: Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>,
): Record<string, string> {
  const entities: Linkable[] = [
    ...parsed.characters
      .filter((c) => !isVoiceOnlyCharacter(c.id, c.name))
      .map((c) => ({ id: c.id, name: c.name, kind: 'character' as const, text: `${c.full_description ?? ''} ${c.reference_still_prompt ?? ''}`, basedOn: c.based_on ?? null })),
    ...parsed.locations
      .map((l) => ({ id: l.id, name: l.name, kind: 'location' as const, text: `${l.full_description ?? ''} ${l.reference_still_prompt ?? ''}`, basedOn: l.based_on ?? null })),
    ...parsed.props
      .filter((p) => p.generates_reference_still && p.reference_still_prompt)
      .map((p) => ({ id: p.id, name: p.name, kind: 'prop' as const, text: `${p.full_description ?? ''} ${p.reference_still_prompt ?? ''}`, basedOn: p.based_on ?? null })),
  ];
  const order = new Map(entities.map((e, i) => [e.id, i]));
  const mentions = (e: Linkable, id: string) => new RegExp(`\\b${id}\\b(?![-A-Z0-9])`).test(e.text);

  const direct: Record<string, string> = {};
  for (const entity of entities) {
    if (entity.basedOn && entity.basedOn !== entity.id && order.has(entity.basedOn)) {
      direct[entity.id] = entity.basedOn;
      continue;
    }
    const earlier = entities.filter((o) => o.kind === entity.kind && order.get(o.id)! < order.get(entity.id)!);
    const base =
      earlier.find((o) => mentions(entity, o.id) || mentions(o, entity.id)) ??
      earlier.find((o) =>
        plainName(o.name).length > 0 && plainName(o.name) === plainName(entity.name) &&
        // Two guards are not one guard. Guises of one performer are written
        // with their physical description shared word for word.
        (entity.kind !== 'character' || sharesAPassage(o.text, entity.text))) ??
      earlier.find((o) => sameFamily(o, entity)) ??
      (entity.kind === 'location'
        ? earlier.find((o) => placeStem(o.id) !== null && placeStem(o.id) === placeStem(entity.id))
        : undefined);
    if (base) direct[entity.id] = base.id;
  }

  // Follow each link to its root, giving up on a loop.
  const roots: Record<string, string> = {};
  for (const id of Object.keys(direct)) {
    let at = direct[id]!;
    const seen = new Set([id]);
    while (direct[at] && !seen.has(at)) {
      seen.add(at);
      at = direct[at]!;
    }
    if (at !== id && !seen.has(at)) roots[id] = at;
  }
  return roots;
}
