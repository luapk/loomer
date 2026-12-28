/**
 * Credit packs: what is on sale, and the sums the interface does with them.
 *
 * Pure, with no Stripe SDK, so pages and components can read prices without
 * pulling the payment client into the browser. Prices are GBP, in pence.
 */

/** `id` is stored on the user for automatic top-up, so don't rename one. */
export const PACKS = [
  { id: 'small', name: 'Starter', credits: 150, pence: 1000, label: '£10', note: 'about three boards' },
  { id: 'medium', name: 'Project', credits: 400, pence: 2500, label: '£25', note: '7% bonus credits' },
  { id: 'large', name: 'Studio', credits: 850, pence: 5000, label: '£50', note: '13% bonus credits' },
] as const;

export type Pack = (typeof PACKS)[number];
export type PackId = Pack['id'];

export function packById(id: string): Pack | null {
  return PACKS.find((pack) => pack.id === id) ?? null;
}

/** What a pound buys in the smallest pack. Bigger packs are measured against it. */
const BASE_CREDITS_PER_POUND = PACKS[0].credits / (PACKS[0].pence / 100);

/** Credits a pack gives beyond the smallest pack's rate. Zero for the smallest. */
export function bonusCredits(pack: Pick<Pack, 'credits' | 'pence'>): number {
  return Math.max(0, Math.round(pack.credits - (pack.pence / 100) * BASE_CREDITS_PER_POUND));
}

/** Pence per credit, to one decimal place: 6.7, 6.3, 5.9. */
export function pencePerCredit(pack: Pick<Pack, 'credits' | 'pence'>): number {
  return Math.round((pack.pence / pack.credits) * 10) / 10;
}

/**
 * The pack to point at. With a shortfall, the smallest pack that covers it,
 * or the largest when none does. With none, the middle pack.
 */
export function suggestedPack(shortfall = 0): Pack {
  if (shortfall <= 0) return PACKS[1];
  return PACKS.find((pack) => pack.credits >= shortfall) ?? PACKS[PACKS.length - 1]!;
}
