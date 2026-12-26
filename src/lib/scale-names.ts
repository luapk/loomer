/**
 * Shot sizes in words. The shot list stores the trade abbreviation (MCU, WS);
 * the interface says it out loud. Anything unrecognised is shown as written.
 */
const SCALE_NAMES: Record<string, string> = {
  EWS: 'Extreme wide', ELS: 'Extreme wide', WS: 'Wide', LS: 'Wide', MWS: 'Medium wide', MLS: 'Medium wide',
  MS: 'Medium', MCU: 'Medium close-up', CU: 'Close-up', ECU: 'Extreme close-up', BCU: 'Big close-up',
  OTS: 'Over the shoulder', POV: 'Point of view', INSERT: 'Insert',
};

export function scaleName(scale: string | undefined): string | undefined {
  if (!scale) return undefined;
  return SCALE_NAMES[scale.trim().toUpperCase()] ?? scale;
}
