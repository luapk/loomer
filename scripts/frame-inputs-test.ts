/** Unit checks for frame input fingerprints and staleness. */
import {
  hashText,
  shotConditioning,
  computeFrameInputs,
  staleReasons,
  describeStaleReason,
} from '../src/lib/frame-inputs.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

const styleLock = {
  look: 'Cold interrogation noir, hard shadows', dp_reference: null, lens_default: '35mm', colour_grade: 'Desaturated teal',
  film_stock_feel: null, lighting_register: 'Single hard overhead source', texture: null,
  negative_style: 'No HDR', aspect_ratio: '2.39:1', raw_block: '',
};
const grammar = {
  scale: 'MS', angle: 'Eye-level', triangle_position: 'External reverse', camera_move: 'Static', lens: '35mm',
  line_of_interest: 'Between the two men', screen_direction: 'Neutral', thirty_degree_check: 'n/a', cut_in: 'Hard cut', cut_out: 'Hard cut',
};
const parsed = {
  style_lock: styleLock,
  characters: [
    { id: 'CHAR-VINNIE', name: 'Vinnie' },
    { id: 'CHAR-NARRATOR', name: 'Narrator (V.O.)' },
  ],
  locations: [{ id: 'LOC-BASEMENT', name: 'Basement' }],
  props: [
    { id: 'PROP-ROPE', name: 'Rope', state_transitions: 'Shots 1-3: binding both wrists.' },
    { id: 'PROP-PLIERS', name: 'Pliers', state_transitions: null },
  ],
  shots: [{
    shot_number: 2, grammar, key_frame_prompt: 'A man sits bound to a chair.',
    continuity: { characters: ['CHAR-VINNIE', 'CHAR-NARRATOR'], location_id: 'LOC-BASEMENT', props_persisting: ['PROP-ROPE'], props_introduced: [] },
  }],
} as unknown as ParsedStoryboard;
const shot = parsed.shots[0]!;
const refs: Record<string, string> = {
  'CHAR-VINNIE': 'https://b/vinnie-1.png', 'LOC-BASEMENT': 'https://b/basement.png',
  'PROP-ROPE': 'https://b/rope.png', 'PROP-PLIERS': 'https://b/pliers.png',
};
const ctx = (over: Partial<Parameters<typeof computeFrameInputs>[0]> = {}) => ({
  parsed, shot, renderStyle: 'PHOTOREAL', styleKey: null, model: 'gemini-2.5-flash-image',
  refUrl: (id: string) => refs[id] ?? null, ...over,
});

check('hash is stable', hashText('abc') === hashText('abc'));
check('hash notices a change', hashText('abc') !== hashText('abd'));

const cond = shotConditioning(parsed, shot);
check('voice-over is never conditioned', !cond.characters.includes('CHAR-NARRATOR') && !cond.primary.includes('CHAR-NARRATOR'));
check('continuity entities are primary', ['CHAR-VINNIE', 'LOC-BASEMENT', 'PROP-ROPE'].every((id) => cond.primary.includes(id)));
check('other props ride along', cond.secondaryProps.length === 1 && cond.secondaryProps[0] === 'PROP-PLIERS');
const condEx = shotConditioning(parsed, shot, ['PROP-PLIERS', 'CHAR-VINNIE']);
check('excluded entities drop out', condEx.secondaryProps.length === 0 && !condEx.primary.includes('CHAR-VINNIE') && !condEx.characters.includes('CHAR-VINNIE'));

const base = computeFrameInputs(ctx());
check('refs recorded per entity', Object.keys(base.refs).length === 4);
check('aspect recorded as the model canvas', base.aspect === '21:9');
check('same board yields no reasons', staleReasons(base, computeFrameInputs(ctx())).length === 0);
check('frames without a record are not judged', staleReasons(null, base).length === 0);

const newRef = computeFrameInputs(ctx({ refUrl: (id) => (id === 'CHAR-VINNIE' ? 'https://b/vinnie-2.png' : refs[id] ?? null) }));
const r1 = staleReasons(base, newRef);
check('a replaced reference is the only reason', r1.length === 1 && r1[0]?.kind === 'ref_changed' && (r1[0] as { entityId: string }).entityId === 'CHAR-VINNIE', JSON.stringify(r1));
check('reason reads plainly', describeStaleReason(r1[0]!, () => 'Vinnie') === 'Vinnie has a different reference image.');

const lostRef = staleReasons(base, computeFrameInputs(ctx({ refUrl: (id) => (id === 'PROP-ROPE' ? null : refs[id] ?? null) })));
check('a removed reference is noticed', lostRef.some((r) => r.kind === 'ref_removed'));
const gainedRef = staleReasons(computeFrameInputs(ctx({ refUrl: (id) => (id === 'PROP-ROPE' ? null : refs[id] ?? null) })), base);
check('an added reference is noticed', gainedRef.some((r) => r.kind === 'ref_added'));

const edited = { ...parsed, shots: [{ ...shot, key_frame_prompt: 'A man sits bound to a chair, head bowed.' }] } as ParsedStoryboard;
check('a prompt edit is noticed', staleReasons(base, computeFrameInputs(ctx({ parsed: edited, shot: edited.shots[0]! }))).some((r) => r.kind === 'prompt'));

const regrammar = { ...parsed, shots: [{ ...shot, grammar: { ...grammar, angle: 'Low angle' } }] } as ParsedStoryboard;
check('a grammar change is noticed', staleReasons(base, computeFrameInputs(ctx({ parsed: regrammar, shot: regrammar.shots[0]! }))).some((r) => r.kind === 'prompt'));

const renumbered = { ...parsed, shots: [{ ...shot, grammar: { ...grammar, thirty_degree_check: '30°+ from shot 05' } }] } as ParsedStoryboard;
const renumberedAgain = { ...parsed, shots: [{ ...shot, grammar: { ...grammar, thirty_degree_check: '30°+ from shot 06' } }] } as ParsedStoryboard;
check('a renumbered shot mention is not a change', staleReasons(
  computeFrameInputs(ctx({ parsed: renumbered, shot: renumbered.shots[0]! })),
  computeFrameInputs(ctx({ parsed: renumberedAgain, shot: renumberedAgain.shots[0]! })),
).length === 0);

const restate = { ...parsed, props: [{ ...parsed.props[0]!, state_transitions: 'Shots 1-3: cut loose.' }, parsed.props[1]!] } as ParsedStoryboard;
check('a story-state change is noticed', staleReasons(base, computeFrameInputs(ctx({ parsed: restate }))).some((r) => r.kind === 'prompt'));

check('a style mode change is noticed', staleReasons(base, computeFrameInputs(ctx({ renderStyle: 'WATERCOLOUR_SKETCH' }))).some((r) => r.kind === 'style'));
const regraded = { ...parsed, style_lock: { ...styleLock, colour_grade: 'Warm amber' } } as ParsedStoryboard;
check('a grade change is noticed', staleReasons(base, computeFrameInputs(ctx({ parsed: regraded }))).some((r) => r.kind === 'style'));
const a = computeFrameInputs(ctx({ renderStyle: 'STYLE_REF', styleKey: 'style-a' }));
const b = computeFrameInputs(ctx({ renderStyle: 'STYLE_REF', styleKey: 'style-b' }));
check('a different named style is noticed', staleReasons(a, b).some((r) => r.kind === 'style'));

const reshaped = { ...parsed, style_lock: { ...styleLock, aspect_ratio: '9:16' } } as ParsedStoryboard;
check('a frame shape change is noticed', staleReasons(base, computeFrameInputs(ctx({ parsed: reshaped }))).some((r) => r.kind === 'aspect'));

check('a model change alone is not staleness', staleReasons(base, computeFrameInputs(ctx({ model: 'gemini-3-pro-image-preview' }))).length === 0);

const excluded = computeFrameInputs(ctx({ excluded: ['PROP-PLIERS'] }));
check('an exclusion is recorded and honoured', excluded.excluded?.[0] === 'PROP-PLIERS' && excluded.refs['PROP-PLIERS'] === undefined);
check('an excluded frame is current against its own exclusion', staleReasons(excluded, computeFrameInputs(ctx({ excluded: excluded.excluded }))).length === 0);

const override = computeFrameInputs(ctx({ promptOverride: 'Something else entirely.' }));
check('the prompt actually sent is what is hashed', override.prompt !== base.prompt);

// ── Scene master ──
const laidOut = computeFrameInputs(ctx({ geography: 'https://b/wide-1.png' }));
check('the master a frame was laid out against is recorded', laidOut.geo === 'https://b/wide-1.png');
check('no master, nothing recorded', !('geo' in base));
check('a re-rendered master flags the frames that used it',
  staleReasons(laidOut, computeFrameInputs(ctx({ geography: 'https://b/wide-2.png' }))).some((r) => r.kind === 'master'));
check('the same master is not a reason', staleReasons(laidOut, computeFrameInputs(ctx({ geography: 'https://b/wide-1.png' }))).length === 0);
check('switching the option on does not flag old frames', staleReasons(base, laidOut).length === 0);
check('switching it off does not either', staleReasons(laidOut, base).length === 0);
check('the master reason has words', describeStaleReason({ kind: 'master' }, (id) => id).includes('wide shot'));

// ── Kept variations ──
const noted = computeFrameInputs(ctx({ note: true, noteIds: ['low', 'tighter'] }));
check('a one-off note records what it was made of', noted.note === true && noted.noteIds?.join() === 'low,tighter');
check('ids without a note are not recorded', !('noteIds' in computeFrameInputs(ctx({ noteIds: ['low'] }))));

console.log(
  fail === 0
    ? `\x1b[32m  ✔ ${pass}/${pass + fail} frame input tests passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
