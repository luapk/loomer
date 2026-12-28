/**
 * What a rendered frame was made from, and whether that is still what the
 * board says.
 *
 * Nothing used to record a frame's inputs, so a frame rendered against a
 * reference that has since been replaced looked exactly as current as one
 * rendered a second ago. Each render now stores a small fingerprint, and the
 * same function recomputes it from the live board to say which frames have
 * fallen behind — and why.
 *
 * Pure, and shared by server and client: the server stores the fingerprint at
 * render time, the client compares it as the user changes things.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { isVoiceOnlyCharacter } from './character-identity';
import { buildStoryStateLine } from './shot-state';
import { buildScaleBlock } from './scale-ledger';
import { propsInFrame } from './props-in-frame';
import { seenIndirectly } from './seen-indirectly';
import { referencesFor } from './image-models';
import { isTightFraming } from './shot-size';
import { styleTextForShot } from './style-lock-prompt';
import { modelAspectRatio } from './aspect-ratio';

type Shot = ParsedStoryboard['shots'][number];

export type FrameInputs = {
  v: 1;
  /**
   * Which rules chose the references and wrote the story state. Absent on
   * frames rendered when every prop rode along on every frame.
   */
  rule?: 2 | 3;
  /** Hash of everything textual that describes this frame. */
  prompt: string;
  /** Reference image actually attached, per entity. */
  refs: Record<string, string>;
  /** Hash of the look: render mode plus the style text or the named style. */
  style: string;
  model: string;
  aspect: string;
  /** Entities deliberately left out of this render. */
  excluded?: string[];
  /** A one-off director's note shaped this render; it is not part of the board. */
  note?: boolean;
  /** Which variations that note was made of, so they can be kept. */
  noteIds?: string[];
  /** The scene-master frame this render was laid out against, if any. */
  geo?: string;
};

/** cyrb53 — a fast, well-distributed string hash. Not cryptographic; it only has to notice change. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/**
 * What is in a frame and can therefore be given a reference still.
 *
 * - characters: those physically in frame (a voice-over is never rendered)
 * - location: where the shot is set
 * - props: only those a viewer can see in this frame (see props-in-frame.ts)
 *
 * Every prop on the board used to ride along on every frame, on the theory
 * that an image model would not draw a prop where it did not belong. It does:
 * a reference picture is read as a request. See
 * docs/decisions/REVISIT-conditioning.md.
 */
export function shotConditioning(
  parsed: Pick<ParsedStoryboard, 'characters' | 'props'>,
  shot: Shot,
  excluded: Iterable<string> = [],
  prompt?: string,
): { characters: string[]; location: string | null; props: string[] } {
  const skip = new Set(excluded);
  const nameOf = (id: string) => parsed.characters.find((c) => c.id === id)?.name ?? '';
  const characters = [...new Set(shot.continuity.characters)].filter(
    (cid) => !isVoiceOnlyCharacter(cid, nameOf(cid)) && !skip.has(cid),
  );
  const location = skip.has(shot.continuity.location_id) ? null : shot.continuity.location_id;
  const props = propsInFrame(parsed, shot, prompt).filter((id) => !skip.has(id));
  return { characters, location, props };
}

/**
 * How many reference pictures a render may carry.
 *
 * PROJECT_BRIEF sets four ("quality plateaus around 4") and the flash models'
 * own guidance is three or so; past that each reference counts for less, and
 * a face that is one picture in eight stops being held. The Pro model and
 * Nano Banana 3 are built to mix more; the number for each model is kept in
 * image-models.ts.
 */
export function referenceBudget(model: string): number {
  return referencesFor(model);
}

/**
 * The reference stills to attach to a render, in attachment order, within the
 * model's budget.
 *
 * People come first: a face is what drifts most and is noticed soonest. In a
 * tight frame the props it shows outrank the setting, which is mostly out of
 * frame; in a wider one the setting outranks them. A scene's wide shot given
 * as a layout guide already shows the place, so it takes a slot and the
 * location still goes last.
 */
export function attachedReferences({
  parsed,
  shot,
  refUrl,
  model,
  excluded = [],
  prompt,
  geography,
}: {
  parsed: Pick<ParsedStoryboard, 'characters' | 'props'>;
  shot: Shot;
  refUrl: (entityId: string) => string | null;
  model: string;
  excluded?: Iterable<string>;
  prompt?: string;
  geography?: string | null;
}): { id: string; url: string }[] {
  const conditioning = shotConditioning(parsed, shot, excluded, prompt);
  const { characters, location } = conditioning;
  // A prop the frame shows only as a faint reflection or shadow is described
  // in words alone. Its picture would be drawn as the thing itself.
  const indirect = seenIndirectly(parsed, conditioning.props, prompt ?? shot.key_frame_prompt);
  const props = conditioning.props.filter((id) => !indirect[id]?.faint);
  const place = location ? [location] : [];
  const settingLast = Boolean(geography) || isTightFraming(shot.grammar.scale);
  const ranked = settingLast ? [...characters, ...props, ...place] : [...characters, ...place, ...props];

  const budget = Math.max(1, referenceBudget(model) - (geography ? 1 : 0));
  const kept = new Set<string>();
  for (const id of ranked) {
    if (kept.size >= budget) break;
    if (refUrl(id)) kept.add(id);
  }

  // Attachment order stays people, place, things whatever the ranking was.
  return [...characters, ...place, ...props]
    .filter((id) => kept.has(id))
    .map((id) => ({ id, url: refUrl(id)! }));
}

export interface FrameInputContext {
  parsed: ParsedStoryboard;
  shot: Shot;
  /** The selected reference image for an entity, if it has one. */
  refUrl: (entityId: string) => string | null;
  renderStyle: string;
  /** Identifies the named style in STYLE_REF mode (its id). */
  styleKey: string | null;
  model: string;
  excluded?: string[];
  /** The prompt text actually sent, when it differs from the stored one. */
  promptOverride?: string;
  note?: boolean;
  noteIds?: string[];
  /** URL of the scene-master frame given as a layout guide. */
  geography?: string | null;
}

export function computeFrameInputs({
  parsed,
  shot,
  refUrl,
  renderStyle,
  styleKey,
  model,
  excluded = [],
  promptOverride,
  note,
  noteIds,
  geography,
}: FrameInputContext): FrameInputs {
  const refs: Record<string, string> = {};
  for (const { id, url } of attachedReferences({
    parsed, shot, refUrl, model, excluded, prompt: promptOverride, geography,
  })) {
    refs[id] = url;
  }

  const styleText =
    renderStyle === 'STYLE_REF'
      ? (styleKey ?? '')
      : renderStyle === 'PHOTOREAL'
        ? styleTextForShot(parsed.style_lock, shot.shot_number)
        : '';

  return {
    v: 1,
    rule: 3,
    prompt: hashText(
      [
        promptOverride ?? shot.key_frame_prompt,
        // Shot numbers inside grammar prose ("30°+ from shot 04") move when a
        // frame is inserted or reordered; that is not a change to this frame.
        JSON.stringify(shot.grammar).replace(/\bshots?\s+\d{1,3}(?:\s*[-–—]\s*\d{1,3})?/gi, 'shot#'),
        JSON.stringify(shot.continuity.screen_positions ?? null),
        buildStoryStateLine(parsed, shot, { excluded, prompt: promptOverride }),
        buildScaleBlock(parsed, shot, { excluded, prompt: promptOverride }),
      ].join('\u0001'),
    ),
    refs,
    style: hashText(`${renderStyle}\u0001${styleText}`),
    model,
    aspect: modelAspectRatio(parsed.style_lock.aspect_ratio),
    ...(excluded.length > 0 ? { excluded: [...excluded].sort() } : {}),
    ...(note ? { note: true } : {}),
    ...(note && noteIds && noteIds.length > 0 ? { noteIds } : {}),
    ...(geography ? { geo: geography } : {}),
  };
}

export type StaleReason =
  | { kind: 'prompt' }
  | { kind: 'style' }
  | { kind: 'aspect' }
  | { kind: 'master' }
  | { kind: 'ref_changed'; entityId: string }
  | { kind: 'ref_added'; entityId: string }
  | { kind: 'ref_removed'; entityId: string };

/**
 * Why a rendered frame no longer matches the board. Empty when it is current.
 *
 * A frame with no stored inputs predates this record; it is treated as current
 * rather than flagged, because nothing is known either way.
 *
 * The image model is recorded but is not a reason: choosing a different model
 * for the next render does not make the frames already on the board wrong.
 */
export function staleReasons(
  stored: FrameInputs | null | undefined,
  current: FrameInputs,
): StaleReason[] {
  if (!stored || stored.v !== 1) return [];
  // A frame rendered under the earlier rules carried every prop on the board
  // and hashed different wording. Neither difference is a change the user
  // made, so neither is held against it.
  const sameRules = stored.rule === current.rule;
  const reasons: StaleReason[] = [];
  if (sameRules && stored.prompt !== current.prompt) reasons.push({ kind: 'prompt' });
  if (stored.style !== current.style) reasons.push({ kind: 'style' });
  if (stored.aspect !== current.aspect) reasons.push({ kind: 'aspect' });
  // Only when this frame was laid out against a master that has since been
  // re-rendered. Switching the option on or off is not a reason: it does not
  // make the frames already on the board wrong.
  if (stored.geo && current.geo && stored.geo !== current.geo) reasons.push({ kind: 'master' });
  for (const [entityId, url] of Object.entries(current.refs)) {
    const before = stored.refs[entityId];
    if (before === undefined) reasons.push({ kind: 'ref_added', entityId });
    else if (before !== url) reasons.push({ kind: 'ref_changed', entityId });
  }
  if (sameRules) {
    for (const entityId of Object.keys(stored.refs)) {
      if (current.refs[entityId] === undefined) reasons.push({ kind: 'ref_removed', entityId });
    }
  }
  return reasons;
}

/** One plain sentence per reason, for a tooltip. */
export function describeStaleReason(reason: StaleReason, nameOf: (entityId: string) => string): string {
  switch (reason.kind) {
    case 'prompt': return 'The shot itself changed.';
    case 'style': return 'The look changed.';
    case 'aspect': return 'The frame shape changed.';
    case 'master': return 'The scene’s wide shot was redone after this frame matched it.';
    case 'ref_changed': return `${nameOf(reason.entityId)} has a new still.`;
    case 'ref_added': return `${nameOf(reason.entityId)} now has a still.`;
    case 'ref_removed': return `${nameOf(reason.entityId)} no longer has a still.`;
  }
}
