/**
 * How a shot's text prompt is assembled.
 *
 * The board run and the single-frame regen used to carry their own copies of
 * everything in this file, and the two drifted. One definition means a change
 * to the guard, the grammar line or the style handling lands in both paths.
 *
 * Pure — no SDK, no database — so it can be unit tested.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { buildDofLine } from './photoreal-style';
import { styleTextForShot, buildPhotorealDeclaration } from './style-lock-prompt';
import { rewriteNegations } from './positive-phrasing';
import { styleDirective } from './styles';
import { buildAspectLine } from './aspect-ratio';
import { framingOf } from './shot-size';

export const WATERCOLOUR_STYLE =
  'Pencil sketch with simple watercolour wash. Clean hand-drawn pencil line work, loose gestural marks, flat areas of muted translucent watercolour colour, white paper showing through, minimal detail. Traditional storyboard illustration. No photorealism, no CGI, no digital art. Naturalistic human anatomy and facial proportions throughout — eyes sized as in real life, iris occupying roughly one-third of visible eye height with natural sclera visible on both sides. No enlarged irises, no anime-style or cartoon-style eye exaggeration, no chibi proportions, no Disney-inflated eyes.';


// Single-frame guard prepended to every shot prompt. A key_frame_prompt that
// carries editorial cross-cut language ("match cut", "intercut", references to
// a parallel timeline) makes Gemini render a diptych. This guard forces a
// single continuous frame regardless of what the prompt text implies.
export const SINGLE_FRAME_GUARD =
  'Render ONE single continuous frame — a single photographic moment in a single location. ' +
  'DO NOT produce a split-screen, diptych, side-by-side panels, before/after panels, inset images, ' +
  'picture-in-picture, collage, or any multi-panel layout. DO NOT add text overlays, captions, or labels. ' +
  'Lettering, numerals, logos, engraving and signage appear ONLY where the description below spells out the exact text; ' +
  'every other surface, object and garment stays plain and unmarked. ' +
  'If the description below mentions a "match cut", "intercut", "meanwhile", or another shot/timeline, ' +
  'ignore that editorial language entirely and depict ONLY this one shot\'s frozen moment.';

// Restates the shot's cinematic grammar as the compositional authority, so
// framing decisions come from the storyboard skill's grammar — not from the
// perspective/geometry of whichever reference image happens to be attached.
export function buildGrammarLine(grammar: ParsedStoryboard['shots'][number]['grammar']): string {
  const framing = framingOf(grammar.scale);
  const bits = [
    framing ? `shot size ${framing.name} (${grammar.scale})` : `shot size ${grammar.scale}`,
    `camera angle ${grammar.angle}`,
    `lens ${grammar.lens}`,
    `screen direction ${grammar.screen_direction}`,
  ];
  // Spatial staging comes from the storyboard skill's film grammar — the
  // triangle system, line of interest, and 30-degree adjacency. Stating it
  // explicitly (with the rules it implies) is what keeps character-to-camera
  // and character-to-character geography consistent across cuts.
  const staging = [
    grammar.line_of_interest ? `The line of interest (axis) runs: ${grammar.line_of_interest}.` : '',
    grammar.triangle_position ? `Camera position in the triangle system: ${grammar.triangle_position}.` : '',
    grammar.thirty_degree_check ? `Relation to adjacent shots: ${grammar.thirty_degree_check}.` : '',
  ].filter(Boolean).join(' ');
  // The size as a trade code is a weak signal next to reference pictures; what
  // fills the frame is one the model follows.
  const fills = framing ? `FRAMING (authoritative): ${framing.name}. ${framing.fills}\n` : '';
  return (
    fills +
    `CAMERA GRAMMAR (authoritative — the frame's composition, perspective, and camera placement MUST follow this, never the geometry of any reference image): ${bits.join(', ')}.\n` +
    `SPATIAL STAGING (authoritative — classical film grammar, obey exactly): ${staging} ` +
    'Apply the 180-degree rule: the camera stays on its established side of the line of interest, so every character holds the SAME screen side (left/right) and the SAME eyeline direction they hold in adjacent shots of this scene. ' +
    'Characters looking at each other must have opposing eyelines (one looks frame-left, the other frame-right). ' +
    'Foreground/background depth, relative distances between characters, and their positions within the set must stay consistent with the described geography — never mirror, flip, or restage the scene.'
  );
}

export interface ShotPromptOptions {
  keyFramePrompt: string;
  renderStyle: string;
  styleLock: ParsedStoryboard['style_lock'];
  /** Drives register selection within the style lock. */
  shotNumber?: number;
  grammar?: ParsedStoryboard['shots'][number]['grammar'];
  /** The condition of each prop the frame shows — see src/lib/shot-state.ts. */
  storyState?: string;
  /** How big everything in frame really is — see src/lib/scale-ledger.ts. */
  scale?: string;
}

export function buildShotPrompt({
  keyFramePrompt,
  renderStyle,
  styleLock,
  shotNumber,
  grammar,
  storyState,
  scale,
}: ShotPromptOptions): string {
  const grammarLine = grammar ? `${buildGrammarLine(grammar)}\n\n` : '';
  // Negated performance direction ("he is not smiling yet") reads as topic
  // emphasis to an image model and produces the opposite of what it asks for.
  const body = rewriteNegations(keyFramePrompt);
  const stateBlock = [scale, storyState].filter(Boolean).map((block) => `\n\n${block}`).join('');
  // The frame shape leads, alongside the single-frame guard: both describe the
  // canvas itself rather than anything in it.
  const head = `${SINGLE_FRAME_GUARD}\n\n${buildAspectLine(styleLock.aspect_ratio)}`;

  if (renderStyle === 'WATERCOLOUR_SKETCH') {
    return `${head}\n\n${grammarLine}Style: ${WATERCOLOUR_STYLE}\n\n${body}${stateBlock}`;
  }
  if (renderStyle === 'STYLE_REF') {
    // Style declaration is handled separately by the named style's summary;
    // the prompt just carries the grammar guard and key-frame description.
    return `${head}\n\n${grammarLine}${body}${stateBlock}`;
  }
  const dofLine = grammar ? `${buildDofLine(grammar.scale)} ` : '';
  const styleText = styleTextForShot(styleLock, shotNumber);
  return `${head}\n\n${grammarLine}Style: ${styleText} ${dofLine}\n\n${body}${stateBlock}`;
}

// Returns a style declaration placed BEFORE reference images so the model
// anchors to the output medium before it sees any photographic references.
// STYLE_REF mode uses the named style's written summary — see renderShotImage.
export function buildStyleDeclaration(
  renderStyle: string,
  styleLock: ParsedStoryboard['style_lock'],
  shotNumber?: number,
  grammar?: ParsedStoryboard['shots'][number]['grammar'],
  styleSummary: string | null = null,
): string {
  if (renderStyle === 'WATERCOLOUR_SKETCH') {
    return `OUTPUT STYLE (mandatory): ${WATERCOLOUR_STYLE} Every element in the output MUST conform to this style — including characters and locations taken from reference images.`;
  }
  if (renderStyle === 'STYLE_REF') {
    return styleDirective(styleSummary);
  }
  return buildPhotorealDeclaration(styleLock, shotNumber, grammar?.scale);
}
