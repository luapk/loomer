/** Unit checks for which image models are offered, and what a board does when its model moves on. */
import {
  KNOWN_IMAGE_MODELS,
  DEFAULT_IMAGE_MODEL,
  looksLikeImageModel,
  offeredModels,
  settleModel,
  pickerModels,
  creditsFor,
  referencesFor,
  knownImageModel,
} from '../src/lib/image-models.js';
import { imageCost, IMAGE_CREDIT_COST } from '../src/lib/credits.js';
import { referenceBudget } from '../src/lib/frame-inputs.js';

let pass = 0;
let fail = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) { pass++; return; }
  fail++;
  console.error(`  \x1b[31m✘ ${label}\x1b[0m${detail ? `\n      ${detail}` : ''}`);
}
const ids = (models: { id: string }[]) => models.map((m) => m.id).join();

// ── The registry ─────────────────────────────────────────────────────────────
check('every model has a price and a reference limit', KNOWN_IMAGE_MODELS.every((m) => m.credits >= 1 && m.references >= 1));
check('no model is listed twice', new Set(KNOWN_IMAGE_MODELS.map((m) => m.id)).size === KNOWN_IMAGE_MODELS.length);
check('every replacement is itself known', KNOWN_IMAGE_MODELS.every((m) => !m.replacedBy || knownImageModel(m.replacedBy) !== undefined));
check('a replacement costs what its preview did', KNOWN_IMAGE_MODELS.every((m) => !m.replacedBy || knownImageModel(m.replacedBy)?.credits === m.credits));
check('the default is known', knownImageModel(DEFAULT_IMAGE_MODEL) !== undefined);
check('no interface text uses a long dash', KNOWN_IMAGE_MODELS.every((m) => !/[—–]/.test(m.label + m.description)));
check('prices are read from the registry', imageCost('gemini-nano-banana-3') === creditsFor('gemini-nano-banana-3') && IMAGE_CREDIT_COST['gemini-2.5-flash-image'] === 1);
check('an unpriced model is charged the top rate', imageCost('gemini-something-new-image') === 4 && imageCost(null) === 4);
check('the top rate is the dearest known model', Math.max(...KNOWN_IMAGE_MODELS.map((m) => m.credits)) === imageCost('gemini-something-new-image'));
check('the default is the recommended model', knownImageModel(DEFAULT_IMAGE_MODEL)?.badge === 'Recommended' && DEFAULT_IMAGE_MODEL === 'gemini-nano-banana-3');
check('only one model is recommended', KNOWN_IMAGE_MODELS.filter((m) => m.badge === 'Recommended').length === 1);
check('Pro is 4 credits, released and preview alike', imageCost('gemini-3-pro-image') === 4 && imageCost('gemini-3-pro-image-preview') === 4);
check('reference limits are read from the registry', referenceBudget('gemini-nano-banana-3') === referencesFor('gemini-nano-banana-3') && referenceBudget('gemini-3-pro-image') === 6);
check('an unknown model carries four', referenceBudget('gemini-something-new-image') === 4);

// ── Reading Google's list ────────────────────────────────────────────────────
check('an image model is recognised', looksLikeImageModel('gemini-2.5-flash-image', ['generateContent', 'countTokens']));
check('the newer naming is recognised', looksLikeImageModel('gemini-nano-banana-3'));
check('a text model is not', !looksLikeImageModel('gemini-3-pro', ['generateContent']));
check('Imagen is a different call', !looksLikeImageModel('imagen-4.0-generate-001', ['predict']));
check('an embedding model is not', !looksLikeImageModel('gemini-embedding-image-001', ['embedContent']));
check('a model that cannot generate is not', !looksLikeImageModel('gemini-9-image', ['countTokens']));

// ── What is offered ──────────────────────────────────────────────────────────
const listed = [
  { id: 'gemini-2.5-flash-image' },
  { id: 'gemini-3-pro-image' },
  { id: 'gemini-nano-banana-3' },
  { id: 'gemini-nano-banana-4', displayName: 'Nano Banana 4', actions: ['generateContent'] },
];
const member = offeredModels(listed, { admin: false });
const admin = offeredModels(listed, { admin: true });
check('a member is offered the known models Google lists, cheapest first',
  ids(member) === 'gemini-2.5-flash-image,gemini-nano-banana-3,gemini-3-pro-image', ids(member));
check('a model Google does not list is not offered', !member.some((m) => m.id === 'gemini-3-pro-image-preview'));
check('an admin also sees a model released since', ids(admin).endsWith('gemini-nano-banana-4'), ids(admin));
const fresh = admin.find((m) => m.id === 'gemini-nano-banana-4');
check('it takes Google\'s name, the top price and a new mark', fresh?.label === 'Nano Banana 4' && fresh.credits === 4 && fresh.isNew === true);
check('a member never sees an untried model', member.every((m) => !m.isNew));

const both = offeredModels([{ id: 'gemini-3-pro-image' }, { id: 'gemini-3-pro-image-preview' }], { admin: false });
check('a preview is dropped once its replacement is listed', ids(both) === 'gemini-3-pro-image', ids(both));
const previewOnly = offeredModels([{ id: 'gemini-3-pro-image-preview' }], { admin: false });
check('a preview with no replacement listed is still offered', ids(previewOnly) === 'gemini-3-pro-image-preview');

const unknown = offeredModels(null, { admin: false });
check('when Google cannot be asked, everything known is offered', unknown.length === KNOWN_IMAGE_MODELS.length);

// ── What a board does ────────────────────────────────────────────────────────
check('a board keeps a model that is on offer', settleModel('gemini-nano-banana-3', member) === 'gemini-nano-banana-3');
check('a board on a replaced preview moves to the replacement', settleModel('gemini-3-pro-image-preview', member) === 'gemini-3-pro-image');
check('a board on a known model Google does not list stays put',
  settleModel('gemini-3.1-flash-image-preview', member) === 'gemini-3.1-flash-image-preview');
check('a board on an ID nobody knows moves to the default', settleModel('gemini-2.0-flash-preview-image-generation', member) === DEFAULT_IMAGE_MODEL);
check('a board with no model gets the default', settleModel(null, member) === DEFAULT_IMAGE_MODEL);
check('with nothing on offer a known model is kept', settleModel('gemini-3-pro-image', []) === 'gemini-3-pro-image');

const rows = pickerModels(member, 'gemini-3.1-flash-image-preview');
check('the picker shows a board\'s own model even when it is not on offer',
  rows.length === member.length + 1 && rows[rows.length - 1]?.description === 'Not in Google\u2019s current list');
check('and adds nothing when it is', pickerModels(member, 'gemini-nano-banana-3').length === member.length);
check('and nothing before the list has loaded', pickerModels([], 'gemini-nano-banana-3').length === 0);

console.log(
  fail === 0
    ? `\x1b[32m  ✔ image models: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
