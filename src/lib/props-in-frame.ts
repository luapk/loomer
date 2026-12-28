/**
 * Which props a viewer can actually see in a frame.
 *
 * `props_persisting` answers a different question: it lists what exists in the
 * story at this point. A lit fuse persists through a close-up of a face; a
 * ship that has not been revealed yet persists as far as the Bible is
 * concerned. Attaching a reference picture for each of those told the image
 * model to draw them, so one orb turned up in nearly every frame of a board.
 *
 * The parser now records `props_in_frame` per shot. Boards parsed before that,
 * and shots edited by hand, fall back to reading the frame description.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { stateForShot } from './prop-state';
import { isTightFraming } from './shot-size';

type Prop = ParsedStoryboard['props'][number];
type Shot = ParsedStoryboard['shots'][number];

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'with', 'in', 'on', 'for', 'to', 'prop']);

/** "held below frame", "out of shot", "off-screen": named, but not seen. */
const OFF_FRAME =
  /\b(?:below|beneath|under|out of|outside(?: of)?|off|beyond|past)[- ](?:the\s+)?(?:(?:bottom|top|edge)\s+(?:of\s+)?(?:the\s+)?)?(?:frame|shot|screen|camera)\b|\boff-?screen\b|\bunseen\b|\bnot (?:yet )?(?:visible|seen|in (?:frame|shot))\b|\bno longer (?:visible|in (?:frame|shot))\b|\bhidden from (?:view|camera)\b/i;

/** A state that puts the prop on or in the hands of a person. */
const ON_A_PERSON =
  /\b(?:worn|wearing|wears|tied|bound|binding|binds|strapped|cuffed|gagged|blindfolded|carried|carrying|carries|holding|holds|gripped|clutched|slung|pinned to|(?:held|gripped|clutched) in (?:his|her|their)|(?:around|round|on|over|across) (?:his|her|their|both))\b/i;

/**
 * "A warm glow from the now-blazing brass orb": the prop is where the light
 * comes from, not something in the picture.
 */
const ONLY_ITS_LIGHT =
  /\b(?:glow|light|reflection|shadow|warmth|flash|flicker|spill|sound|noise|smoke)\s+(?:of|from|cast by|thrown by|off)\s+(?:the\s+|an?\s+|its\s+|her\s+|his\s+)?(?:[\w'’-]+\s+){0,3}$/i;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const tokens = (text: string) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

const idWords = (prop: Prop) => tokens(prop.id.replace(/^PROP-/, '').replace(/-/g, ' '));

/** The name before any " — appearance" tail the reference sync may have added. */
const nameWords = (prop: Prop) => tokens(prop.name.split(/\s[—–]\s/)[0] ?? prop.name);

/** Every distinctive word of a prop's ID and name. */
export const propWords = (prop: Prop): string[] => [...new Set([...idWords(prop), ...nameWords(prop)])];

/**
 * How the text treats `word`: named as something on screen, named only as
 * being out of view ("the match held below frame", or in a tight frame "a
 * glow from the orb"), or not named at all.
 */
function mention(text: string, word: string, tight: boolean): 'seen' | 'off' | 'absent' {
  const pattern = new RegExp(`\\b${escapeRegExp(word)}(?:e?s)?\\b`, 'gi');
  let found = false;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    found = true;
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 48);
    const clause = after.split(/[,.;:!?\n—–]/)[0] ?? '';
    // In a tight frame, a prop named only as the source of light or sound is
    // behind or beside the camera's subject, not in view.
    const asSource = tight && ONLY_ITS_LIGHT.test(text.slice(Math.max(0, match.index - 70), match.index));
    if (!OFF_FRAME.test(clause) && !asSource) return 'seen';
  }
  return found ? 'off' : 'absent';
}

/**
 * Props visible in this frame, in Bible order.
 *
 * With `props_in_frame` recorded, that list is the answer. Without it:
 * - a prop introduced in this shot is in frame;
 * - a prop the shot carries over is in frame when the description names it
 *   (any distinctive word of its name or ID) as something on screen;
 * - a prop the shot does not list is in frame only when the description
 *   names it in full (every word of its ID);
 * - a prop the description never names is still in frame when the Bible says
 *   it is on a person at this point (rope binding the wrists, a bag slung
 *   over a shoulder), someone is in the shot, and the frame is wide enough to
 *   show it. That is the case story state exists for: ropes that the
 *   description forgot and the picture then dropped.
 *
 * @param prompt the frame description to read, when it differs from the stored one
 */
export function propsInFrame(
  parsed: Pick<ParsedStoryboard, 'props'>,
  shot: Shot,
  prompt: string = shot.key_frame_prompt,
): string[] {
  const recorded = shot.continuity.props_in_frame;
  if (recorded) {
    const wanted = new Set(recorded);
    return parsed.props.filter((p) => wanted.has(p.id)).map((p) => p.id);
  }

  const introduced = new Set(shot.continuity.props_introduced);
  const carried = new Set(shot.continuity.props_persisting);
  const someoneInShot = shot.continuity.characters.length > 0;
  const wideEnough = !isTightFraming(shot.grammar.scale);

  return parsed.props
    .filter((prop) => {
      if (introduced.has(prop.id)) return true;

      const byId = idWords(prop);
      const words = carried.has(prop.id) ? [...new Set([...byId, ...nameWords(prop)])] : byId;
      const mentions = words.map((word) => mention(prompt, word, !wideEnough));

      if (carried.has(prop.id) ? mentions.includes('seen') : byId.length > 0 && mentions.every((m) => m === 'seen')) {
        return true;
      }
      // Named, but as something out of frame: that settles it.
      if (mentions.includes('off')) return false;

      const state = stateForShot(prop.state_transitions, shot.shot_number);
      return Boolean(state) && ON_A_PERSON.test(state!) && someoneInShot && wideEnough;
    })
    .map((prop) => prop.id);
}
