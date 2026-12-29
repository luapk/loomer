/**
 * Light (Lightbox) and dark (Viewfinder).
 *
 * The choice is one of three: light, dark, or follow the device. It lives in
 * localStorage, because it belongs to this browser rather than to the account,
 * and it is applied as `data-theme` on <html>, which the tokens in
 * app/globals.css key off.
 */

export type ThemeChoice = 'light' | 'dark' | 'system';
export type Theme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'loomer-theme';

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Auto' },
];

/** Anything that is not a known choice, a missing value included, follows the device. */
export function parseThemeChoice(stored: string | null | undefined): ThemeChoice {
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

export function resolveTheme(choice: ThemeChoice, deviceIsDark: boolean): Theme {
  if (choice === 'system') return deviceIsDark ? 'dark' : 'light';
  return choice;
}

/**
 * Runs in <head> before first paint, so a dark page never flashes light. It
 * is a string because it must run before any bundle loads, and it repeats the
 * two functions above in miniature; scripts/theme-test.ts holds them together.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var c=localStorage.getItem('${THEME_STORAGE_KEY}');var d=c==='dark'||(c!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){document.documentElement.dataset.theme='light';}})();`;

const DEVICE_QUERY = '(prefers-color-scheme: dark)';

export function readThemeChoice(): ThemeChoice {
  try {
    return parseThemeChoice(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    // Storage can be blocked (private mode, a strict policy). Follow the device.
    return 'system';
  }
}

export function applyTheme(choice: ThemeChoice): Theme {
  const theme = resolveTheme(choice, window.matchMedia(DEVICE_QUERY).matches);
  document.documentElement.dataset.theme = theme;
  return theme;
}

/** Remembers the choice and applies it. */
export function saveThemeChoice(choice: ThemeChoice): Theme {
  try {
    if (choice === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice);
  } catch {
    // Not remembered, but still applied for this visit.
  }
  return applyTheme(choice);
}

/**
 * While the choice is "follow the device", re-applies when the device flips
 * (sunset, or the user changing their system setting). Returns the unsubscribe.
 */
export function followDevice(getChoice: () => ThemeChoice): () => void {
  const query = window.matchMedia(DEVICE_QUERY);
  const onChange = () => {
    if (getChoice() === 'system') applyTheme('system');
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
