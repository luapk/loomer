/**
 * The image models a board can be rendered with.
 *
 * The list of what exists comes from Google at run time (see
 * image-model-list.ts). This file holds what Google cannot tell us: the name
 * we show, what we charge, and how many reference pictures a frame may carry.
 * It is the only place a model ID is written down.
 *
 * A model Google lists that is not here yet is offered to admins only, at the
 * top price, marked as new. Adding one entry below releases it to everyone.
 */

export interface KnownImageModel {
  id: string;
  /** Name shown in the picker. */
  label: string;
  description: string;
  /**
   * Credits charged per image, as a whole number. Priced by what the model is
   * worth to a board, never below about twice what Google charges for it. The
   * sums are in docs/decisions/REVISIT-billing.md.
   */
  credits: number;
  /** How many reference pictures a frame may carry on this model. */
  references: number;
  /** For a preview ID: the released model that took its place. */
  replacedBy?: string;
  /** A short mark beside the name in the picker. */
  badge?: string;
}

/** In the order they are shown: cheapest first. */
export const KNOWN_IMAGE_MODELS: KnownImageModel[] = [
  {
    id: 'gemini-2.5-flash-image',
    label: 'Nano Banana',
    description: 'Quick drafts at the lowest price',
    credits: 1,
    references: 4,
  },
  {
    id: 'gemini-3.1-flash-image',
    label: 'Nano Banana 2',
    description: 'Sharper detail',
    credits: 2,
    references: 4,
  },
  {
    id: 'gemini-3.1-flash-image-preview',
    label: 'Nano Banana 2 (preview)',
    description: 'Sharper detail',
    credits: 2,
    references: 4,
    replacedBy: 'gemini-3.1-flash-image',
  },
  {
    // Google's price list has it at $0.0336 a picture at the default size,
    // less than the original Nano Banana, so 2 credits is a wide margin.
    id: 'gemini-nano-banana-3',
    label: 'Nano Banana 3',
    description: 'Google\u2019s best and most precise yet',
    badge: 'Recommended',
    credits: 2,
    references: 6,
  },
  {
    id: 'gemini-3-pro-image',
    label: 'Nano Banana Pro',
    description: 'Finest lettering and dense detail',
    credits: 4,
    references: 6,
  },
  {
    id: 'gemini-3-pro-image-preview',
    label: 'Nano Banana Pro (preview)',
    description: 'Finest lettering and dense detail',
    credits: 4,
    references: 6,
    replacedBy: 'gemini-3-pro-image',
  },
];

/**
 * What a board uses when none has been chosen: the best model on offer, which
 * is also the one that earns most per picture. Where Google does not list it
 * for this key, settleModel falls to the first model that is listed.
 */
export const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-3';

/** A model with no entry above is charged at the top rate. */
export const UNKNOWN_MODEL_CREDITS = 4;

/** A model with no entry above carries the brief's four reference pictures. */
export const UNKNOWN_MODEL_REFERENCES = 4;

export function knownImageModel(id: string | null | undefined): KnownImageModel | undefined {
  return id ? KNOWN_IMAGE_MODELS.find((model) => model.id === id) : undefined;
}

/** A model as Google's own list describes it. */
export interface ListedModel {
  id: string;
  displayName?: string | null;
  /** What the model can be asked to do, where Google says. */
  actions?: string[] | null;
}

/**
 * Whether a model from Google's list makes pictures the way Loomer asks for
 * them: a Gemini model, named for images, that answers generateContent.
 * Imagen is a different call and is left out, as are models that only read
 * pictures.
 */
export function looksLikeImageModel(id: string, actions?: string[] | null): boolean {
  if (!/^gemini-/.test(id)) return false;
  if (!/image|nano-banana/.test(id)) return false;
  if (/embedding|understanding|imagen/.test(id)) return false;
  return !actions || actions.length === 0 || actions.includes('generateContent');
}

/** A model as the picker shows it. */
export interface OfferedModel {
  id: string;
  label: string;
  description: string;
  credits: number;
  /** Listed by Google, with no entry here yet. */
  isNew: boolean;
  /** Reference pictures a frame can carry: how much of the cast it can hold. */
  references: number;
  /** A short mark beside the name, where a model has earned one. */
  badge?: string;
}

const offer = (model: KnownImageModel): OfferedModel => ({
  id: model.id,
  label: model.label,
  description: model.description,
  credits: model.credits,
  isNew: false,
  references: model.references,
  ...(model.badge ? { badge: model.badge } : {}),
});

/**
 * What to offer, given what Google lists. `listed` is null when Google could
 * not be asked: then everything known is offered, as before there was a list
 * to check.
 */
export function offeredModels(listed: ListedModel[] | null, viewer: { admin: boolean }): OfferedModel[] {
  if (!listed) return KNOWN_IMAGE_MODELS.map(offer);

  const live = new Set(listed.map((model) => model.id));
  const known = KNOWN_IMAGE_MODELS
    .filter((model) => live.has(model.id))
    // A preview is dropped once the model that replaced it is on offer.
    .filter((model) => !(model.replacedBy && live.has(model.replacedBy)))
    .map(offer);
  if (!viewer.admin) return known;

  const fresh = listed
    .filter((model) => !knownImageModel(model.id) && looksLikeImageModel(model.id, model.actions))
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((model) => ({
      id: model.id,
      label: model.displayName?.trim() || model.id,
      description: 'Not tried here yet',
      credits: UNKNOWN_MODEL_CREDITS,
      isNew: true,
      references: referencesFor(model.id),
    }));
  return [...known, ...fresh];
}

/**
 * The model a board should use, given the one it saved and what is on offer.
 *
 * A preview that has been replaced moves to its replacement, which is the
 * same model at the same price. Any other known model is kept even when it
 * is not on offer: Google's list leaving one out is not proof it has stopped
 * working, and moving a board to a different model changes what it costs.
 * Only an ID nobody recognises falls back to the default.
 */
export function settleModel(saved: string | null | undefined, offered: OfferedModel[]): string {
  const has = (id: string | undefined): id is string => Boolean(id) && offered.some((model) => model.id === id);
  if (has(saved ?? undefined)) return saved as string;
  const known = knownImageModel(saved);
  if (has(known?.replacedBy)) return known?.replacedBy as string;
  if (known) return known.id;
  if (has(DEFAULT_IMAGE_MODEL)) return DEFAULT_IMAGE_MODEL;
  return offered[0]?.id ?? DEFAULT_IMAGE_MODEL;
}

/**
 * The picker's rows: what is on offer, plus the board's own model when that
 * is not among them, so the picker never shows one model while the board
 * uses another.
 */
export function pickerModels(offered: OfferedModel[], current: string): OfferedModel[] {
  if (offered.length === 0 || offered.some((model) => model.id === current)) return offered;
  return [
    ...offered,
    {
      id: current,
      label: knownImageModel(current)?.label ?? current,
      description: 'Not in Google\u2019s current list',
      credits: creditsFor(current),
      isNew: false,
      references: referencesFor(current),
    },
  ];
}

/** Credits for one image on `model`. */
export function creditsFor(model: string | null | undefined): number {
  return knownImageModel(model)?.credits ?? UNKNOWN_MODEL_CREDITS;
}

/** Reference pictures a frame may carry on `model`. */
export function referencesFor(model: string | null | undefined): number {
  return knownImageModel(model)?.references ?? UNKNOWN_MODEL_REFERENCES;
}
