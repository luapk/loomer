/**
 * The scene master: one wide frame per scene that the scene's other frames are
 * given as a guide to where things are.
 *
 * Photoreal frames are otherwise rendered blind to each other. Each gets the
 * location's reference still and its own prompt, so the door, the window and
 * which side each person sits on are decided afresh every time. Passing the
 * previous frame fixed that in sketch mode but not in photoreal, where the
 * model treated a same-medium image as content to composite.
 *
 * A master is a different bet: it is the scene's own widest shot, rendered
 * first, and offered with an instruction that the new frame is a different
 * camera set-up of the same room. Whether a given image model honours that is
 * something only real renders can show, which is why the option is a board
 * setting that starts off.
 *
 * Pure: no SDK, no database.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { groupByScene } from './continuity-plan';
import { ladderIndex, SCALE_LADDER } from './frame-edit';

type Shot = ParsedStoryboard['shots'][number];

/** The tightest size that still shows the room. */
const WIDEST_USEFUL = SCALE_LADDER.indexOf('MWS');

/**
 * The shot whose frame the rest of its scene is laid out against, or null.
 *
 * It has to actually show the place: a scene made only of mediums and
 * close-ups has no master, and its frames are rendered as before. Among wide
 * shots the widest wins, and the earliest of equals.
 */
export function pickSceneMaster(scene: Shot[]): Shot | null {
  if (scene.length < 2) return null;
  let best: Shot | null = null;
  let bestAt = Infinity;
  for (const shot of scene) {
    const at = ladderIndex(shot.grammar.scale);
    if (at === -1 || at > WIDEST_USEFUL) continue;
    if (at < bestAt) { best = shot; bestAt = at; }
  }
  return best;
}

/** The order to render a scene in: its master first, then the rest as written. */
export function renderOrder(scene: Shot[]): Shot[] {
  const master = pickSceneMaster(scene);
  if (!master) return scene;
  return [master, ...scene.filter((s) => s.shot_number !== master.shot_number)];
}

/** The master for the scene a shot belongs to, or null if it has none or is the master itself. */
export function masterFor(shots: Shot[], shotNumber: number): Shot | null {
  const scene = groupByScene(shots).find((group) => group.some((s) => s.shot_number === shotNumber));
  if (!scene) return null;
  const master = pickSceneMaster(scene);
  return master && master.shot_number !== shotNumber ? master : null;
}

/** Only photoreal uses a master; sketch mode has the previous frame, and a named style its own references. */
export function usesSceneMaster(renderStyle: string, enabled: boolean): boolean {
  return enabled && renderStyle === 'PHOTOREAL';
}

export const GEOGRAPHY_REFERENCE_NOTE =
  '[GEOGRAPHY REFERENCE — LAYOUT ONLY, DO NOT COPY THE PICTURE: The image below is the wide establishing view of this same location from this same scene. Use it for one thing: where things are. Keep the architecture, the furniture, doors and windows where it shows them, keep each person on the side of the room it shows them on, and keep the light coming from the same direction. The frame you are making is a DIFFERENT camera set-up — its own distance, angle and framing as described below — so do not reproduce this composition, do not inset, overlay or border it, and do not include anything from it that the new camera position would not see.]';
