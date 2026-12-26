/**
 * Carrying a continuity bible from one board to the next.
 *
 * A long script gets split and run as two boards. Each run used to write its
 * own bible, so the same character came out with two descriptions, two IDs
 * and two sets of reference stills — a different person in the second half.
 *
 * Continuing from an earlier board hands its bible to the new board's plan
 * request, which is told to reuse the IDs and copy the entries word for word.
 * Because the IDs then match, the approved reference stills can be copied
 * across as well.
 */
import { z } from 'zod';

const Entity = z.object({
  id: z.string(),
  name: z.string().optional(),
  full_description: z.string(),
});

const Bible = z.object({
  characters: z.array(Entity).default([]),
  locations: z.array(Entity).default([]),
  props: z.array(Entity).default([]),
});

/**
 * The bible of a parsed board, as markdown in the skill's heading style.
 *
 * Takes `unknown` because it reads a Json column: a board parsed under an
 * older schema, or not parsed at all, yields null rather than throwing.
 */
export function bibleMarkdownFromBoard(parsedJson: unknown): string | null {
  const bible = Bible.safeParse(parsedJson);
  if (!bible.success) return null;

  const section = (title: string, entities: z.infer<typeof Entity>[]) =>
    entities.length === 0
      ? ''
      : `### ${title}\n\n` +
        entities
          .map((e) => `#### ${e.id}${e.name ? ` — ${e.name}` : ''}\n\n${e.full_description.trim()}`)
          .join('\n\n');

  const parts = [
    section('Characters', bible.data.characters),
    section('Locations', bible.data.locations),
    section('Props', bible.data.props),
  ].filter(Boolean);

  return parts.length > 0 ? parts.join('\n\n') : null;
}

/** Entity IDs in a parsed board's bible. */
export function bibleEntityIds(parsedJson: unknown): string[] {
  const bible = Bible.safeParse(parsedJson);
  if (!bible.success) return [];
  return [...bible.data.characters, ...bible.data.locations, ...bible.data.props].map((e) => e.id);
}

/**
 * Which of the source board's entities the new board kept.
 *
 * Only these can take the source's reference stills: a still is an identity
 * anchor for one ID, and an ID the new board doesn't have has nothing to anchor.
 */
export function carriedEntityIds(sourceParsed: unknown, targetParsed: unknown): string[] {
  const target = new Set(bibleEntityIds(targetParsed));
  return bibleEntityIds(sourceParsed).filter((id) => target.has(id));
}
