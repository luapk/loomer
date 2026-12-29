import { test, expect, type Page } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard } from './helpers';

/** Answers the model list as if Google had been asked, so the test decides what exists. */
async function googleLists(page: Page, models: { id: string; label: string; credits?: number; isNew?: boolean }[]) {
  await page.route('**/api/google-models', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source: 'google',
        models: models.map((m) => ({ description: 'From the test', credits: 1, isNew: false, available: true, ...m })),
      }),
    });
  });
}

const savedModel = async (id: string) =>
  (await db().storyboard.findUniqueOrThrow({ where: { id }, select: { image_model: true } })).image_model;

async function openPicker(page: Page, id: string) {
  await page.goto(`/storyboard/${id}`);
  await page.getByRole('tab', { name: /Elements/ }).click();
  const picker = page.getByTestId('image-model');
  await expect(picker).toBeVisible();
  return picker;
}

test.describe('image models', () => {
  test('the list is served, with a price on every model', async ({ page }) => {
    await signUp(page, uniqueEmail('models'));
    const res = await page.request.get('/api/google-models');
    expect(res.status()).toBe(200);
    const body = (await res.json()) as { source: string; models: { id: string; credits: number; isNew: boolean }[] };
    // No real key in the test run, so Google cannot be asked and the known models are offered.
    expect(body.source).toBe('fallback');
    expect(body.models.map((m) => m.id)).toContain('gemini-nano-banana-3');
    expect(body.models.every((m) => m.credits >= 1 && m.isNew === false)).toBe(true);
  });

  test('a signed-out request cannot list models', async ({ request }) => {
    expect((await request.get('/api/google-models')).status()).toBe(401);
  });

  test('a board on a preview Google replaced moves to the replacement, and the move is saved', async ({ page }) => {
    const email = uniqueEmail('moved');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await db().storyboard.update({ where: { id }, data: { image_model: 'gemini-3-pro-image-preview' } });
    await googleLists(page, [
      { id: 'gemini-2.5-flash-image', label: 'Nano Banana' },
      { id: 'gemini-3-pro-image', label: 'Nano Banana Pro', credits: 3 },
    ]);

    const picker = await openPicker(page, id);
    await expect(picker).toHaveAttribute('data-value', 'gemini-3-pro-image');
    await expect(picker).toContainText('Nano Banana Pro');
    await expect.poll(() => savedModel(id)).toBe('gemini-3-pro-image');
  });

  test('a board on a model Google does not list keeps it, and the picker says so', async ({ page }) => {
    const email = uniqueEmail('kept');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await db().storyboard.update({ where: { id }, data: { image_model: 'gemini-3.1-flash-image-preview' } });
    await googleLists(page, [{ id: 'gemini-2.5-flash-image', label: 'Nano Banana' }]);

    const picker = await openPicker(page, id);
    await expect(picker).toHaveAttribute('data-value', 'gemini-3.1-flash-image-preview');
    await expect(picker).toContainText('Not in Google’s current list');
    expect(await savedModel(id)).toBe('gemini-3.1-flash-image-preview');
  });

  test('a board with no model of its own starts on the recommended one', async ({ page }) => {
    const email = uniqueEmail('default');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await googleLists(page, [
      { id: 'gemini-2.5-flash-image', label: 'Nano Banana' },
      { id: 'gemini-nano-banana-3', label: 'Nano Banana 3', credits: 2 },
    ]);

    const picker = await openPicker(page, id);
    await expect(picker).toHaveAttribute('data-value', 'gemini-nano-banana-3');
  });

  test('and on the first model listed where Google does not offer that one', async ({ page }) => {
    const email = uniqueEmail('fallback');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await googleLists(page, [{ id: 'gemini-2.5-flash-image', label: 'Nano Banana' }]);

    const picker = await openPicker(page, id);
    await expect(picker).toHaveAttribute('data-value', 'gemini-2.5-flash-image');
    await expect(picker).not.toContainText('Not in Google’s current list');
  });

  test('a newly released model can be picked and shows its price', async ({ page }) => {
    const email = uniqueEmail('new');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await googleLists(page, [
      { id: 'gemini-2.5-flash-image', label: 'Nano Banana' },
      { id: 'gemini-nano-banana-4', label: 'Nano Banana 4', credits: 3, isNew: true },
    ]);

    const picker = await openPicker(page, id);
    await picker.click();
    await expect(page.getByRole('option')).toHaveCount(2);
    const fresh = page.getByTestId('image-model-option-gemini-nano-banana-4');
    // Name, mark and price are separate pieces, not one run-on sentence.
    await expect(fresh).toContainText('Nano Banana 4');
    await expect(fresh).toContainText('New');
    await expect(fresh).toContainText('3 credits');
    await fresh.click();
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(picker).toHaveAttribute('data-value', 'gemini-nano-banana-4');
    await expect(picker).toContainText('3 credits');
  });

  test('the picker works from the keyboard', async ({ page }) => {
    const email = uniqueEmail('keys');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await googleLists(page, [
      { id: 'gemini-2.5-flash-image', label: 'Nano Banana' },
      { id: 'gemini-nano-banana-3', label: 'Nano Banana 3', credits: 2 },
    ]);

    const picker = await openPicker(page, id);
    await picker.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('listbox')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(picker).toHaveAttribute('data-value', 'gemini-nano-banana-3');
    await expect(picker).toBeFocused();

    await picker.click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(picker).toHaveAttribute('data-value', 'gemini-nano-banana-3');
  });

  test('a long project name is set as a short name with a line under it', async ({ page }) => {
    const email = uniqueEmail('title');
    await signUp(page, email);
    const { id } = await seedStoryboard(email, 'Wrong Midnight — the Fuse to the Ship');

    await page.goto(`/storyboard/${id}`);
    await expect(page.getByTestId('board-name')).toHaveText('Wrong Midnight');
    await expect(page.getByTestId('board-line')).toHaveText('The Fuse to the Ship');

    await page.goto('/list');
    await expect(page.getByRole('heading', { name: 'Wrong Midnight', exact: true })).toBeVisible();
    await expect(page.getByText('The Fuse to the Ship', { exact: true })).toBeVisible();
  });
});
