/**
 * Deciding what the continuity check looks at.
 *
 * The check used to compare frames only inside a run of shots that share a
 * location, and skipped any run with fewer than two rendered frames. That
 * leaves out exactly the cuts that go wrong: an intercut sequence is all
 * one-shot runs, a match cut crosses a location change by definition, and a
 * character's face drifting between scenes was never compared with anything.
 *
 * So there are two kinds of check:
 *
 *   scene   the frames of one run, checked together for geography
 *   cut     the two frames either side of every boundary between runs,
 *           checked for what carries across: identity, wardrobe, props,
 *           story state, direction of travel
 *
 * Between them every cut between two rendered frames is looked at once.
 *
 * Pure: no SDK, no database.
 */

import type { ParsedStoryboard } from '../schema/storyboard';
import { isVoiceOnlyCharacter } from './character-identity';
import { buildStoryStateLine } from './shot-state';

type Shot = ParsedStoryboard['shots'][number];

/** Frames per scene request. Longer scenes are checked in overlapping windows. */
export const SCENE_WINDOW = 10;
/** Cuts per request. Each is two frames. */
export const CUTS_PER_REQUEST = 5;
/** Reference stills attached to one request. */
export const MAX_REFERENCES = 6;

/** Consecutive shots that share a location. */
export function groupByScene(shots: Shot[]): Shot[][] {
  const scenes: Shot[][] = [];
  for (const shot of [...shots].sort((a, b) => a.shot_number - b.shot_number)) {
    const current = scenes[scenes.length - 1];
    if (current && current[current.length - 1]!.continuity.location_id === shot.continuity.location_id) {
      current.push(shot);
    } else {
      scenes.push([shot]);
    }
  }
  return scenes;
}

export type CheckPlan = {
  /** Runs of two or more rendered frames in one location. */
  scenes: Shot[][];
  /** Groups of cuts between runs; each cut is the frame before and the frame after. */
  cuts: [Shot, Shot][][];
  /** How many distinct cuts are covered by the plan. */
  cutCount: number;
  /** How many rendered frames take part in at least one check. */
  frameCount: number;
};

/**
 * What to check, given which shots have a rendered frame.
 *
 * An unrendered shot is skipped rather than breaking the chain: the frames
 * either side of it are still the two pictures a viewer would see in a row on
 * the board, so they are compared as a cut.
 */
export function planChecks(shots: Shot[], rendered: (shotNumber: number) => boolean): CheckPlan {
  const scenes = groupByScene(shots).map((scene) => scene.filter((s) => rendered(s.shot_number)));
  const populated = scenes.filter((scene) => scene.length > 0);

  const sceneChecks: Shot[][] = [];
  for (const scene of populated) {
    if (scene.length < 2) continue;
    // One frame of overlap, so the cut between two windows is still seen.
    for (let start = 0; start < scene.length - 1; start += SCENE_WINDOW - 1) {
      sceneChecks.push(scene.slice(start, start + SCENE_WINDOW));
    }
  }

  const boundaries: [Shot, Shot][] = [];
  for (let i = 1; i < populated.length; i++) {
    const before = populated[i - 1]!;
    boundaries.push([before[before.length - 1]!, populated[i]![0]!]);
  }
  const cuts: [Shot, Shot][][] = [];
  for (let i = 0; i < boundaries.length; i += CUTS_PER_REQUEST) {
    cuts.push(boundaries.slice(i, i + CUTS_PER_REQUEST));
  }

  const within = populated.reduce((sum, scene) => sum + Math.max(0, scene.length - 1), 0);
  const frames = new Set<number>();
  for (const scene of sceneChecks) for (const s of scene) frames.add(s.shot_number);
  for (const [a, b] of boundaries) { frames.add(a.shot_number); frames.add(b.shot_number); }

  return { scenes: sceneChecks, cuts, cutCount: within + boundaries.length, frameCount: frames.size };
}

/**
 * Which approved references to show alongside a set of shots: the characters
 * who appear most, then props that are meant to persist. Capped, because every
 * reference is an image in the request.
 */
export function referenceIdsFor(
  parsed: Pick<ParsedStoryboard, 'characters'>,
  shots: Shot[],
  hasReference: (entityId: string) => boolean,
  cap = MAX_REFERENCES,
): string[] {
  const nameOf = (id: string) => parsed.characters.find((c) => c.id === id)?.name ?? '';
  const count = new Map<string, number>();
  const bump = (id: string) => count.set(id, (count.get(id) ?? 0) + 1);
  const props = new Map<string, number>();
  for (const shot of shots) {
    for (const id of shot.continuity.characters) {
      if (!isVoiceOnlyCharacter(id, nameOf(id))) bump(id);
    }
    for (const id of [...shot.continuity.props_persisting, ...shot.continuity.props_introduced]) {
      props.set(id, (props.get(id) ?? 0) + 1);
    }
  }
  const byUse = (m: Map<string, number>) =>
    [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
  return [...byUse(count), ...byUse(props)].filter(hasReference).slice(0, cap);
}

/** The text that goes with a frame: what the shot declares and what must be true in it. */
export function describeShotForCheck(
  parsed: Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>,
  shot: Shot,
): string {
  const g = shot.grammar;
  const characters = shot.continuity.characters
    .map((id) => parsed.characters.find((c) => c.id === id)?.name ?? id)
    .join(', ');
  const location = parsed.locations.find((l) => l.id === shot.continuity.location_id)?.name
    ?? shot.continuity.location_id;
  const positions = shot.continuity.screen_positions
    ?.map((p) => `${parsed.characters.find((c) => c.id === p.entity_id)?.name ?? p.entity_id} ${p.position}`)
    .join('; ');
  const state = buildStoryStateLine(parsed, shot);
  const prompt = shot.key_frame_prompt.length > 700
    ? `${shot.key_frame_prompt.slice(0, 700)}…`
    : shot.key_frame_prompt;

  return [
    `Shot ${shot.shot_number} — ${shot.descriptor}`,
    `Location: ${location}`,
    `Scale: ${g.scale} | Angle: ${g.angle} | Move: ${g.camera_move} | Screen direction: ${g.screen_direction}`,
    `Line of interest: ${g.line_of_interest} | Camera position: ${g.triangle_position} | 30° check: ${g.thirty_degree_check}`,
    `Cut in: ${g.cut_in} | Cut out: ${g.cut_out}`,
    `Characters in frame: ${characters || 'none'}`,
    ...(positions ? [`Declared screen positions: ${positions}`] : []),
    ...(state ? [state] : []),
    `Frame description: ${prompt}`,
  ].join('\n');
}

export type RawIssue = {
  shot_number: number;
  related_shots?: number[];
  type: string;
  description: string;
  severity: string;
};

/**
 * Tidies what the checks return: drops issues about shots that weren't in the
 * check (a model naming a shot it wasn't shown), and merges the same finding
 * reported by two overlapping checks.
 */
export function mergeIssues<T extends RawIssue>(results: { shots: number[]; issues: T[] }[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const { shots, issues } of results) {
    const allowed = new Set(shots);
    for (const issue of issues) {
      if (!allowed.has(issue.shot_number)) continue;
      const key = `${issue.shot_number}|${issue.type}|${issue.description.toLowerCase().replace(/\W+/g, ' ').trim()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(issue);
    }
  }
  return out.sort((a, b) => a.shot_number - b.shot_number);
}
