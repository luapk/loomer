/**
 * Props that a frame shows only at one remove: as a reflection, a shadow, or
 * a picture of themselves.
 *
 * A reference still is read by the image model as "draw this here". A shot
 * that wanted a ship's faint, upside-down reflection in a puddle got the ship
 * itself, bright and sharp, laid on the paving beside a pair of boots, and at
 * that size it read as a toy.
 *
 * Read from the frame description. A prop counts as seen indirectly only when
 * the description ties the reflection (or shadow, or picture) to the prop
 * itself and never presents the prop plainly as well: "the orb floats above
 * the paving, its reflection doubled below" still shows the orb.
 *
 * Pure: no SDK, no database.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { propWords } from './props-in-frame';

type Prop = ParsedStoryboard['props'][number];

export type IndirectView = {
  how: 'reflection' | 'shadow' | 'picture';
  /** The description asks for it to be barely there. */
  faint: boolean;
};

const HOW: Record<IndirectView['how'], { word: RegExp; noun: string }> = {
  reflection: { word: /\breflect(?:ions?|ed|s|ing)?\b|\bmirrored\b|\bmirror image\b/i, noun: 'reflection|reflected image|mirror image' },
  shadow: { word: /\bshadows?\b/i, noun: 'shadow' },
  picture: { word: /\b(?:screen|monitor|television|photograph|photo|poster|painting|billboard)\b/i, noun: 'photograph|photo|picture|image|painting|poster' },
};

const FAINT =
  /\b(?:faint|faintly|barely|ghost|ghostly|dim|dimly|subtle|hint of|suggestion of|almost invisible|hard to see|easy to miss)\b/i;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The plain noun a description opens with: "The ship in her first state" → "ship". */
function headNoun(description: string): string | null {
  return /(?:^|\n|:\s)(?:the|an?)\s+([a-z]{3,})\b/i.exec(description)?.[1]?.toLowerCase() ?? null;
}

/** Every word the frame description might use for this prop. */
function aliases(prop: Prop): string[] {
  const head = headNoun(prop.full_description ?? '');
  return [...new Set([...propWords(prop), ...(head ? [head] : [])])];
}

/**
 * How one prop is seen in a frame description, or null when it is simply in
 * the frame (or not mentioned at all).
 */
export function indirectView(prop: Prop, prompt: string): IndirectView | null {
  const words = aliases(prop).map(escapeRegExp);
  if (words.length === 0) return null;
  const alias = `(?:${words.join('|')})(?:e?s)?`;
  const named = new RegExp(`\\b${alias}\\b`, 'i');

  const sentences = prompt.split(/(?<=[.!?])\s+|\n+/).filter((s) => named.test(s));
  if (sentences.length === 0) return null;

  for (const how of Object.keys(HOW) as IndirectView['how'][]) {
    const { word, noun } = HOW[how];
    // Named somewhere without the word at all: the prop is in the frame too.
    if (!sentences.every((s) => word.test(s))) continue;
    // "the reflection of a ship", "the ship-reflection", "the ship's shadow",
    // "the ship appears only as a reflection".
    const bound = new RegExp(
      `\\b(?:${noun})s? of (?:the |an? |its |her |his |their )?(?:[\\w'’-]+ ){0,3}${alias}\\b` +
        `|\\b${alias}(?:['’]s)?[- ](?:${noun})\\b` +
        `|\\b${alias}\\b[^.]{0,60}\\bonly (?:as|in) (?:an? |the |its )?(?:[\\w-]+ ){0,2}(?:${noun})\\b`,
      'i',
    );
    if (!sentences.some((s) => bound.test(s))) continue;
    return { how, faint: sentences.some((s) => FAINT.test(s)) };
  }
  return null;
}

/** Props in `ids` that this frame shows only indirectly, with how. */
export function seenIndirectly(
  parsed: Pick<ParsedStoryboard, 'props'>,
  ids: Iterable<string>,
  prompt: string,
): Record<string, IndirectView> {
  const wanted = new Set(ids);
  const found: Record<string, IndirectView> = {};
  for (const prop of parsed.props) {
    if (!wanted.has(prop.id)) continue;
    const view = indirectView(prop, prompt);
    if (view) found[prop.id] = view;
  }
  return found;
}

const SURFACE: Record<IndirectView['how'], string> = {
  reflection:
    'It appears only as a reflection, where the description puts it: no brighter, sharper or larger ' +
    'than the reflecting surface allows, and broken up by that surface.',
  shadow: 'It appears only as its shadow, where the description puts it: a flat dark shape with no detail.',
  picture:
    'It appears only as a picture of itself, where the description puts it: flat, and no larger than ' +
    'the surface that shows it.',
};

/** What to tell the image model about props seen only at one remove. Empty when there are none. */
export function buildIndirectBlock(views: { name: string; view: IndirectView }[]): string {
  if (views.length === 0) return '';
  const lines = views.map(
    ({ name, view }) =>
      `- ${name} is NOT in this frame as an object. ${SURFACE[view.how]}` +
      (view.faint ? ' Keep it faint: low contrast, easy to miss at a first look.' : '') +
      ' Do not draw the thing itself anywhere in the frame.',
  );
  return `SEEN ONLY AT ONE REMOVE (authoritative):\n${lines.join('\n')}`;
}
