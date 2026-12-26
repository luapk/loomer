import { test, expect } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard } from './helpers';

test.describe('scene master', () => {
  test('the scene-master setting is saved with the board and off by default', async ({ page }) => {
    const email = uniqueEmail('master');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    const read = async () => (await db().storyboard.findUniqueOrThrow({ where: { id }, select: { scene_master: true } })).scene_master;
    expect(await read()).toBe(false);

    const on = await page.request.post(`/api/storyboard/${id}/settings`, {
      data: { render_style: 'PHOTOREAL', image_model: 'gemini-2.5-flash-image', scene_master: true },
    });
    expect(on.status()).toBe(200);
    expect(await read()).toBe(true);

    // A save that doesn't mention it leaves it alone.
    await page.request.post(`/api/storyboard/${id}/settings`, {
      data: { render_style: 'PHOTOREAL', image_model: 'gemini-2.5-flash-image' },
    });
    expect(await read()).toBe(true);
  });
});
