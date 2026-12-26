/** Unit checks for what the continuity check looks at. */
import {
  groupByScene, planChecks, referenceIdsFor, describeShotForCheck, mergeIssues,
  SCENE_WINDOW, CUTS_PER_REQUEST,
} from '../src/lib/continuity-plan.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

type Shot = ParsedStoryboard['shots'][number];
function shot(n: number, location: string, characters: string[] = ['CHAR-MAN'], props: string[] = []): Shot {
  return {
    shot_number: n, descriptor: `Shot ${n}`, function: 'x',
    grammar: {
      scale: 'MS', angle: 'Eye-level', triangle_position: 'External', camera_move: 'Static', lens: '35mm',
      line_of_interest: 'Man to mirror', screen_direction: '→', thirty_degree_check: 'N/A', cut_in: 'Hard cut', cut_out: 'Match cut',
    },
    continuity: {
      characters, location_id: location, props_persisting: props, props_introduced: [],
      light_direction: 'Left', time_of_day: 'Day',
    },
    action_beat: 'x', dialogue_vo: null, sound_design: { sfx: null, ambient: null, music: null },
    key_frame_prompt: `Prompt for shot ${n}.`,
  } as Shot;
}
const all = () => true;
const pairs = (plan: ReturnType<typeof planChecks>) => plan.cuts.flat().map(([a, b]) => `${a.shot_number}-${b.shot_number}`).join(',');

// ── Scenes ──────────────────────────────────────────────────────────────────
{
  const shots = [shot(1, 'A'), shot(2, 'A'), shot(3, 'B'), shot(4, 'A')];
  const scenes = groupByScene(shots);
  check('a return to a location is a new scene', scenes.length === 3 && scenes[0]!.length === 2);
  check('input order does not matter', groupByScene([...shots].reverse()).map((s) => s.length).join() === '2,1,1');
}

// ── The plan ────────────────────────────────────────────────────────────────
{
  const plan = planChecks([shot(1, 'A'), shot(2, 'A'), shot(3, 'A'), shot(4, 'B'), shot(5, 'B')], all);
  check('multi-shot scenes are checked together', plan.scenes.map((s) => s.length).join() === '3,2');
  check('the cut between them is checked too', pairs(plan) === '3-4');
  check('every cut is counted once', plan.cutCount === 4);
  check('every frame takes part', plan.frameCount === 5);
}
{
  // Intercutting: every scene is one shot. The old check looked at none of this.
  const plan = planChecks([shot(1, 'A'), shot(2, 'B'), shot(3, 'A'), shot(4, 'B')], all);
  check('an intercut sequence has no scene checks', plan.scenes.length === 0);
  check('but every one of its cuts is checked', pairs(plan) === '1-2,2-3,3-4' && plan.cutCount === 3);
  check('and every frame takes part', plan.frameCount === 4);
}
{
  const shots = [shot(1, 'A'), shot(2, 'A'), shot(3, 'B'), shot(4, 'C')];
  const plan = planChecks(shots, (n) => n !== 3);
  check('an unrendered shot is stepped over', pairs(plan) === '2-4');
  const lone = planChecks(shots, (n) => n === 2);
  check('one rendered frame is nothing to compare', lone.scenes.length === 0 && lone.cuts.length === 0 && lone.cutCount === 0);
  const gap = planChecks([shot(1, 'A'), shot(2, 'A'), shot(3, 'A')], (n) => n !== 2);
  check('a gap inside a scene still leaves a pair', gap.scenes.length === 1 && gap.scenes[0]!.map((s) => s.shot_number).join() === '1,3');
  const split = planChecks([shot(1, 'A'), shot(2, 'B'), shot(3, 'A')], (n) => n !== 2);
  check('two scenes in one location either side of a gap are a cut', pairs(split) === '1-3' && split.scenes.length === 0);
  check('nothing rendered, nothing planned', planChecks(shots, () => false).frameCount === 0);
}
{
  const long = Array.from({ length: 23 }, (_, i) => shot(i + 1, 'A'));
  const plan = planChecks(long, all);
  check('a long scene is split into windows', plan.scenes.length === 3 && plan.scenes.every((s) => s.length <= SCENE_WINDOW));
  const joins = plan.scenes.slice(1).every((w, i) => w[0]!.shot_number === plan.scenes[i]![plan.scenes[i]!.length - 1]!.shot_number);
  check('windows overlap by a frame so no cut falls between them', joins);
  const covered = new Set(plan.scenes.flatMap((s) => s.map((x) => x.shot_number)));
  check('every frame of the long scene is in a window', covered.size === 23);
  check('no window is a single frame', plan.scenes.every((s) => s.length >= 2));
  const exact = planChecks(Array.from({ length: SCENE_WINDOW }, (_, i) => shot(i + 1, 'A')), all);
  check('a scene that fits is one window', exact.scenes.length === 1);
}
{
  const many = Array.from({ length: 13 }, (_, i) => shot(i + 1, i % 2 ? 'A' : 'B'));
  const plan = planChecks(many, all);
  check('cuts are grouped into requests', plan.cuts.length === Math.ceil(12 / CUTS_PER_REQUEST) && plan.cuts.every((g) => g.length <= CUTS_PER_REQUEST));
  check('no cut is lost in grouping', plan.cuts.flat().length === 12);
}

// ── References ──────────────────────────────────────────────────────────────
{
  const bible = { characters: [
    { id: 'CHAR-MAN', name: 'The Man' }, { id: 'CHAR-HEADBAND', name: 'Headband Man' }, { id: 'CHAR-VO', name: 'Narrator (voice-over)' },
  ] } as unknown as Pick<ParsedStoryboard, 'characters'>;
  const shots = [
    shot(1, 'A', ['CHAR-HEADBAND', 'CHAR-VO'], ['PROP-BRUSH']),
    shot(2, 'A', ['CHAR-MAN', 'CHAR-HEADBAND', 'CHAR-VO']),
    shot(3, 'A', ['CHAR-HEADBAND']),
  ];
  const ids = referenceIdsFor(bible, shots, all);
  check('whoever appears most comes first', ids[0] === 'CHAR-HEADBAND' && ids[1] === 'CHAR-MAN');
  check('a voice-over has no reference to compare', !ids.includes('CHAR-VO'));
  check('props follow characters', ids[2] === 'PROP-BRUSH');
  check('entities without an approved still are left out', referenceIdsFor(bible, shots, (id) => id !== 'CHAR-HEADBAND').join() === 'CHAR-MAN,PROP-BRUSH');
  check('the cap is honoured', referenceIdsFor(bible, shots, all, 1).join() === 'CHAR-HEADBAND');
}

// ── The text with each frame ────────────────────────────────────────────────
{
  const bible = {
    characters: [{ id: 'CHAR-MAN', name: 'The Man' }],
    locations: [{ id: 'A', name: 'Gym' }],
    props: [{ id: 'PROP-ROPE', name: 'Rope', state_transitions: 'Shots 1-2: binding his wrists.' }],
  } as unknown as Pick<ParsedStoryboard, 'characters' | 'locations' | 'props'>;
  const s = shot(2, 'A');
  s.continuity.screen_positions = [{ entity_id: 'CHAR-MAN', position: 'frame-left' }];
  const text = describeShotForCheck(bible, s);
  check('names the shot, location and cast', text.includes('Shot 2') && text.includes('Location: Gym') && text.includes('The Man'));
  check('gives the declared grammar', text.includes('Line of interest: Man to mirror') && text.includes('Cut out: Match cut'));
  check('gives declared screen positions', text.includes('The Man frame-left'));
  check('gives the frame description', text.includes('Prompt for shot 2.'));
  check('gives what must be true at this point in the story', /binding his wrists/.test(text), text);
  const long = { ...s, key_frame_prompt: 'x'.repeat(2000) };
  check('a long prompt is cut, visibly', describeShotForCheck(bible, long).includes('x'.repeat(700) + '…') && !describeShotForCheck(bible, long).includes('x'.repeat(701)));
  check('no characters reads as none', describeShotForCheck(bible, shot(3, 'A', [])).includes('Characters in frame: none'));
}

// ── Merging ─────────────────────────────────────────────────────────────────
{
  const issue = (n: number, description: string, type = 'identity') => ({ shot_number: n, type, description, severity: 'warning' });
  const merged = mergeIssues([
    { shots: [1, 2, 3], issues: [issue(3, 'Man older than reference.'), issue(9, 'Not shown this shot')] },
    { shots: [3, 4], issues: [issue(3, 'man older than reference'), issue(4, 'Brush missing', 'prop')] },
  ]);
  check('the same finding from two checks is kept once', merged.filter((i) => i.shot_number === 3).length === 1);
  check('an issue about a shot that was not shown is dropped', !merged.some((i) => i.shot_number === 9));
  check('issues come back in shot order', merged.map((i) => i.shot_number).join() === '3,4');
  check('different types on one shot are both kept', mergeIssues([{ shots: [1], issues: [issue(1, 'x', 'prop'), issue(1, 'x', 'identity')] }]).length === 2);
}

console.log(
  fail === 0
    ? `\x1b[32m  ✔ continuity plan: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
