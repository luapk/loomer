/**
 * Story state at a point in the sequence.
 *
 * Every shot is generated from its own prompt in isolation, so nothing carries
 * the fact that a rope is still tied or a chair has not yet transformed. The
 * model then picks the most photogenic reading of each prompt independently,
 * which is why a transformation that the script stages as a single match cut
 * arrives in instalments — the chair changing in shot 02, the ropes vanishing
 * in shot 05, and the actual cut landing on a frame with nothing left to
 * transform.
 *
 * The Bible already holds the answer: a prop's `state_transitions` field says
 * exactly which shots it is in which condition. This module reads it and states
 * the condition of every prop the frame actually shows.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { propsInFrame } from './props-in-frame';
import { stateForShot } from './prop-state';

type Prop = ParsedStoryboard['props'][number];
type Shot = ParsedStoryboard['shots'][number];

export { parseStateTransitions, stateForShot, type StateSegment } from './prop-state';

/**
 * Props visible in this frame, each with the condition it is in.
 *
 * Only what is in frame. This used to add every prop whose `state_transitions`
 * covered the shot number, and the block below then said each "must be visibly
 * true in this frame". A prop the story still holds but the camera does not
 * see (a match held below frame, an orb twenty metres overhead in a close-up)
 * was ordered into the picture.
 */
export function propsInPlay(
  props: Prop[],
  shot: Shot,
  inFrame: Iterable<string> = propsInFrame({ props }, shot),
): { prop: Prop; state: string | null; introduced: boolean }[] {
  const visible = new Set(inFrame);
  const introduced = new Set(shot.continuity.props_introduced);

  return props
    .filter((prop) => visible.has(prop.id))
    .map((prop) => ({
      prop,
      state: stateForShot(prop.state_transitions, shot.shot_number),
      introduced: introduced.has(prop.id),
    }));
}

/**
 * The block appended to a shot prompt, stating the condition of each prop the
 * frame shows at this exact point in the story.
 *
 * Returns an empty string when there is nothing concrete to assert — an empty
 * heading would only dilute the prompt.
 *
 * @param options.excluded props deliberately left out of this render
 * @param options.prompt   the frame description, when it differs from the stored one
 */
export function buildStoryStateLine(
  parsed: Pick<ParsedStoryboard, 'props'>,
  shot: Shot,
  options: { excluded?: Iterable<string>; prompt?: string } = {},
): string {
  const skip = new Set(options.excluded ?? []);
  const visible = propsInFrame(parsed, shot, options.prompt).filter((id) => !skip.has(id));
  const inPlay = propsInPlay(parsed.props, shot, visible);
  if (inPlay.length === 0) return '';

  const lines = inPlay.map(({ prop, state, introduced }) => {
    const condition = state ?? 'as described in this shot';
    const note = introduced ? ' (appears for the first time in this shot)' : '';
    return `- ${prop.name}: ${condition}${note}.`;
  });

  return (
    'STORY STATE AT THIS POINT IN THE SEQUENCE (authoritative. Each item below is in this ' +
    'frame, in exactly the condition stated):\n' +
    `${lines.join('\n')}\n` +
    'Show each in this state, not an earlier or later one: nothing from a later shot has ' +
    'happened yet. This list is everything from the wider story that belongs in the frame. ' +
    'Other story objects appear only where the shot description itself puts them in view.'
  );
}
