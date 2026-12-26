import { test, expect } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard, balanceOf } from './helpers';

/**
 * Settings that decide how frames are rendered, and the warning when the
 * approved references were made in a different look. No image model runs.
 */

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function seedWithReference(email: string, renderStyle: 'PHOTOREAL' | 'WATERCOLOUR_SKETCH', madeIn: string | null) {
  const board = await seedStoryboard(email, 'Look');
  await db().storyboard.update({ where: { id: board.id }, data: { render_style: renderStyle, status: 'REFS_APPROVED' } });
  await db().referenceStill.create({
    data: {
      storyboard_id: board.id, entity_id: 'CHAR-TEST', status: 'done', candidates: [png], selected: png,
      ...(madeIn ? { made_in: { [png]: madeIn } } : {}),
    },
  });
  return board.id;
}

test.describe('board look', () => {
  test('warns when approved references were made in a different look', async ({ page }) => {
    const email = uniqueEmail('lookwarn');
    await signUp(page, email);
    const id = await seedWithReference(email, 'WATERCOLOUR_SKETCH', 'PHOTOREAL');
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('button', { name: 'Elements' }).click();
    const notice = page.getByTestId('ref-style-notice');
    await expect(notice).toContainText('1 approved reference was made in Photoreal');
    await expect(notice).toContainText('now set to Pencil and watercolour');
    await expect(notice).toContainText('Test Character');
    await expect(page.getByTestId('restyle-refs')).toBeEnabled();
  });

  test('says nothing when the references match, or predate the record', async ({ page }) => {
    const email = uniqueEmail('lookok');
    await signUp(page, email);
    for (const madeIn of ['PHOTOREAL', null, 'UPLOAD']) {
      const id = await seedWithReference(email, 'PHOTOREAL', madeIn);
      await page.goto(`/storyboard/${id}`);
      await page.getByRole('button', { name: 'Elements' }).click();
      await expect(page.getByText('Test Character').first()).toBeVisible();
      await expect(page.getByTestId('ref-style-notice')).toHaveCount(0);
    }
  });

  test('an upload on a sketch board is a choice, not a mismatch', async ({ page }) => {
    const email = uniqueEmail('lookupload');
    await signUp(page, email);
    const id = await seedWithReference(email, 'WATERCOLOUR_SKETCH', 'UPLOAD');
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('button', { name: 'Elements' }).click();
    await expect(page.getByText('Test Character').first()).toBeVisible();
    await expect(page.getByTestId('ref-style-notice')).toHaveCount(0);
  });

  test('restyling needs an approved reference, and is refused before anything is charged', async ({ page }) => {
    const email = uniqueEmail('restyle');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    const before = await balanceOf(email);
    const res = await page.request.post(`/api/storyboard/${id}/regen-ref`, {
      data: { entityId: 'CHAR-TEST', notes: '', restyle: true },
    });
    expect(res.status()).toBe(422);
    expect(((await res.json()) as { code: string }).code).toBe('NOTHING_APPROVED');
    expect(await balanceOf(email)).toBe(before);
  });
});
