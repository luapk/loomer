/**
 * Which look each reference still was made in.
 *
 * A reference is rendered in the board's style at the time: photographic,
 * pencil-and-wash, or a named style. Frames are then conditioned on it. If the
 * board's style is changed afterwards, the frames are asked for one look while
 * being handed pictures in another, and the model settles that differently on
 * every frame. Nothing recorded what a reference was made in, so nothing could
 * say so.
 *
 * Pure: no SDK, no database.
 */

/** Marks a still the user uploaded. Its look is whatever they chose. */
export const UPLOADED = 'UPLOAD';

/** Identifies a rendered look. A named style is identified by its id. */
export function styleKey(renderStyle: string, styleId: string | null | undefined): string {
  return renderStyle === 'STYLE_REF' ? `STYLE_REF:${styleId ?? ''}` : renderStyle;
}

/** The record of what each candidate was made in, with entries added for new ones. */
export function withMadeIn(
  existing: Record<string, string> | undefined,
  urls: string[],
  key: string,
): Record<string, string> {
  const out = { ...(existing ?? {}) };
  for (const url of urls) out[url] = key;
  return out;
}

export type StyleMismatch = { entityId: string; madeIn: string };

/**
 * Approved references made in a different look from the one the board is now
 * set to.
 *
 * Uploads are never listed: the user supplied that picture on purpose, and a
 * product shot on a sketch board is a choice, not drift. A still with no
 * record predates this and is not judged.
 */
export function refsOutOfStyle(
  stills: Record<string, { selected: string | null; made_in?: Record<string, string> } | undefined>,
  current: string,
): StyleMismatch[] {
  const out: StyleMismatch[] = [];
  for (const [entityId, still] of Object.entries(stills)) {
    if (!still?.selected) continue;
    const madeIn = still.made_in?.[still.selected];
    if (!madeIn || madeIn === UPLOADED || madeIn === current) continue;
    out.push({ entityId, madeIn });
  }
  return out.sort((a, b) => a.entityId.localeCompare(b.entityId));
}

/** A style key in words. `styleName` looks up a named style's name. */
export function describeStyleKey(key: string, styleName: (styleId: string) => string | null = () => null): string {
  if (key === 'PHOTOREAL') return 'Photoreal';
  if (key === 'WATERCOLOUR_SKETCH') return 'Pencil and watercolour';
  if (key === UPLOADED) return 'an upload';
  if (key.startsWith('STYLE_REF:')) return styleName(key.slice('STYLE_REF:'.length)) ?? 'another named style';
  return key;
}

/**
 * The instruction that goes with an approved still when it is re-rendered in
 * a new look: same subject, different rendering.
 */
export const RESTYLE_IDENTITY_NOTE =
  '[SAME SUBJECT, NEW RENDERING: The image below is the approved reference for this subject. Make a new reference of exactly the same subject — the same face, age, build, hair, wardrobe, proportions, materials and distinguishing marks — rendered in the style described. Change only how it is rendered. Do not copy the image\'s lighting, colour treatment, medium or background.]';
