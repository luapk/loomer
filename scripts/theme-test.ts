/** Unit checks for the light and dark theme choice. */
import { parseThemeChoice, resolveTheme, THEME_BOOT_SCRIPT, THEME_STORAGE_KEY, THEME_CHOICES } from '../src/lib/theme.js';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean): void {
  if (ok) pass += 1;
  else {
    fail += 1;
    console.log(`\x1b[31m  ✘ ${name}\x1b[0m`);
  }
}

check('a stored light is light', parseThemeChoice('light') === 'light');
check('a stored dark is dark', parseThemeChoice('dark') === 'dark');
check('nothing stored follows the device', parseThemeChoice(null) === 'system');
check('an unknown value follows the device', parseThemeChoice('sepia') === 'system');
check('an empty value follows the device', parseThemeChoice('') === 'system');

check('light stays light on a dark device', resolveTheme('light', true) === 'light');
check('dark stays dark on a light device', resolveTheme('dark', false) === 'dark');
check('auto is dark on a dark device', resolveTheme('system', true) === 'dark');
check('auto is light on a light device', resolveTheme('system', false) === 'light');

check('three choices are offered', THEME_CHOICES.map((c) => c.value).join() === 'light,dark,system');

/**
 * The boot script is a string that repeats the logic above. Run it against a
 * stand-in for the browser and hold it to the same answers.
 */
function boot(stored: string | null, deviceIsDark: boolean, storageThrows = false): string | undefined {
  const dataset: Record<string, string> = {};
  const fakeWindow = { matchMedia: () => ({ matches: deviceIsDark }) };
  const fakeStorage = {
    getItem: (key: string) => {
      if (storageThrows) throw new Error('blocked');
      return key === THEME_STORAGE_KEY ? stored : null;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the script under test is a string by design: it runs in <head> before any bundle.
  new Function('window', 'document', 'localStorage', THEME_BOOT_SCRIPT)(
    fakeWindow, { documentElement: { dataset } }, fakeStorage,
  );
  return dataset.theme;
}

for (const stored of ['light', 'dark', null, 'sepia'] as const) {
  for (const deviceIsDark of [true, false]) {
    const expected = resolveTheme(parseThemeChoice(stored), deviceIsDark);
    check(`boot script: stored ${String(stored)}, device ${deviceIsDark ? 'dark' : 'light'}`, boot(stored, deviceIsDark) === expected);
  }
}
check('boot script: blocked storage falls back to light', boot(null, true, true) === 'light');

console.log(
  fail === 0
    ? `\x1b[32m  ✔ theme: ${pass} passed\x1b[0m`
    : `\x1b[31m  ✘ ${fail} of ${pass + fail} failed\x1b[0m`,
);
process.exit(fail === 0 ? 0 : 1);
