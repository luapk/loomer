import { test, expect, type Page } from '@playwright/test';
import { signUp, uniqueEmail } from './helpers';

/**
 * Light (Lightbox) and dark (Viewfinder).
 *
 * The choice is made in the menu, remembered in this browser, and applied
 * before first paint so a dark page never flashes light.
 */

const theme = (page: Page) => page.locator('html').getAttribute('data-theme');

async function openMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByTestId('theme-switch')).toBeVisible();
}

test('with nothing chosen the app follows the device', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await signUp(page, uniqueEmail('theme-auto'));
  await page.goto('/list');
  expect(await theme(page)).toBe('dark');

  await openMenu(page);
  await expect(page.getByTestId('theme-system')).toHaveAttribute('aria-checked', 'true');

  // The device flips while the page is open: the app follows without a reload.
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('a choice in the menu applies at once and survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await signUp(page, uniqueEmail('theme-pick'));
  await page.goto('/list');
  expect(await theme(page)).toBe('light');
  const lightGround = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await openMenu(page);
  await page.getByTestId('theme-dark').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('theme-dark')).toHaveAttribute('aria-checked', 'true');

  // The page itself changes, not only the attribute.
  const darkGround = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(darkGround).not.toBe(lightGround);

  await page.reload();
  expect(await theme(page)).toBe('dark');
  await openMenu(page);
  await expect(page.getByTestId('theme-dark')).toHaveAttribute('aria-checked', 'true');

  // A choice beats the device, in both directions.
  await page.getByTestId('theme-light').click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('the sign-in page is themed before anyone signs in', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/login');
  expect(await theme(page)).toBe('dark');
});

test('going back to Auto forgets the choice', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await signUp(page, uniqueEmail('theme-back'));
  await page.goto('/list');
  await openMenu(page);
  await page.getByTestId('theme-dark').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.getByTestId('theme-system').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => window.localStorage.getItem('loomer-theme'))).toBeNull();
});
