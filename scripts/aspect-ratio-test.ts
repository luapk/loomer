/** Unit checks for the board frame shape and the shot prompt that carries it. */
import {
  modelAspectRatio,
  cssAspectRatio,
  aspectValue,
  isCroppedForDisplay,
  buildAspectLine,
  isAspectConfigRejection,
} from '../src/lib/aspect-ratio.js';
import { buildShotPrompt } from '../src/lib/shot-prompt.js';
import type { ParsedStoryboard } from '../src/schema/storyboard.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}

check('16:9 maps to itself', modelAspectRatio('16:9') === '16:9');
check('portrait maps to itself', modelAspectRatio('9:16') === '9:16');
check('scope renders on 21:9', modelAspectRatio('2.39:1') === '21:9' && modelAspectRatio('2.35:1') === '21:9');
check('flat widescreen renders on 16:9', modelAspectRatio('1.85:1') === '16:9');
check('unknown ratio falls back to 16:9', modelAspectRatio('7:5') === '16:9' && modelAspectRatio(null) === '16:9');

check('css ratio is exact', cssAspectRatio('2.39:1') === '2.39 / 1' && cssAspectRatio('9:16') === '9 / 16');
check('ratio value', Math.abs(aspectValue('2.39:1') - 2.39) < 1e-9 && Math.abs(aspectValue('9:16') - 0.5625) < 1e-9);
check('canvas never narrower than the board', (['2.39:1', '2.35:1', '1.85:1'] as const).every((r) => {
  const [w, h] = modelAspectRatio(r).split(':').map(Number);
  return (w ?? 0) / (h ?? 1) <= aspectValue(r);
}));
check('scope is cropped for display', isCroppedForDisplay('2.39:1'));
check('16:9 is not cropped', !isCroppedForDisplay('16:9'));

const scope = buildAspectLine('2.39:1');
check('line names the board ratio', scope.includes('2.39:1 landscape'));
check('cropped line protects the edges', scope.includes('clear of the top and bottom edges') && scope.includes('21:9 canvas'));
check('uncropped line has no crop warning', !buildAspectLine('16:9').includes('trimmed'));
check('portrait is called portrait', buildAspectLine('9:16').includes('9:16 portrait'));
check('square is called square', buildAspectLine('1:1').includes('1:1 square'));
check('line forbids drawn letterbox bars', scope.includes('no letterbox bars'));

check('aspect rejection recognised', isAspectConfigRejection('{"error":{"code":400,"status":"INVALID_ARGUMENT","message":"Invalid aspect ratio 21:9"}}'));
check('image_config rejection recognised', isAspectConfigRejection('status: 400 unknown field image_config'));
check('prompt block is not an aspect rejection', !isAspectConfigRejection('{"code":400,"message":"prompt was blocked"}'));
check('rate limit is not an aspect rejection', !isAspectConfigRejection('{"code":429,"message":"aspect of quota"}'));

const styleLock = {
  look: 'Cold interrogation noir', dp_reference: null, lens_default: '35mm', colour_grade: 'Desaturated teal',
  film_stock_feel: null, lighting_register: 'Single hard overhead source', texture: null,
  negative_style: 'No HDR', aspect_ratio: '2.39:1', raw_block: '',
} as ParsedStoryboard['style_lock'];
for (const renderStyle of ['PHOTOREAL', 'WATERCOLOUR_SKETCH', 'STYLE_REF']) {
  const prompt = buildShotPrompt({ keyFramePrompt: 'A man sits bound to a chair.', renderStyle, styleLock, shotNumber: 1 });
  check(`${renderStyle}: prompt carries the frame format`, prompt.includes('FRAME FORMAT: 2.39:1'));
  check(`${renderStyle}: single-frame guard still leads`, prompt.startsWith('Render ONE single continuous frame'));
}

console.log(
  fail === 0
    ? `\x1b[32m  ✔ ${pass}/${pass + fail} aspect ratio tests passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
