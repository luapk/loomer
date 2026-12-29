import { test, expect } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard, minimalParsedJson, balanceOf } from './helpers';

/**
 * What a render costs, shown before it is asked for, and topping up from the
 * place it was refused. Card payment is not configured in this suite, so the
 * packs are asserted as offered and switched off, never bought.
 */

const swatch = (colour: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="${colour}"/></svg>`,
  )}`;

/** Three shots, one character and one place with approved stills, `done` frames rendered. */
async function seedBoard(email: string, done = 0) {
  const board = await seedStoryboard(email, 'Top up');
  const base = minimalParsedJson('Top up');
  const first = base.shots[0]!;
  const parsed = {
    ...base,
    total_shots: 3,
    characters: [{ ...base.characters[0]!, id: 'CHAR-MAN', name: 'The Man' }],
    locations: [{ ...base.locations[0]!, id: 'LOC-GYM', name: 'Gym' }],
    props: [],
    shots: [1, 2, 3].map((n) => ({
      ...first,
      shot_number: n,
      continuity: { ...first.continuity, characters: ['CHAR-MAN'], location_id: 'LOC-GYM', props_persisting: [], props_introduced: [] },
    })),
  };
  await db().storyboard.update({
    where: { id: board.id },
    data: { parsed_json: parsed as unknown as object, shot_count: 3 },
  });
  for (const [entityId, colour] of [['CHAR-MAN', '#57534e'], ['LOC-GYM', '#0f766e']] as const) {
    const url = swatch(colour);
    await db().referenceStill.create({
      data: { storyboard_id: board.id, entity_id: entityId, status: 'done', candidates: [url], selected: url },
    });
  }
  for (let n = 1; n <= done; n++) {
    await db().shotFrame.create({
      data: { storyboard_id: board.id, shot_number: n, status: 'done', url: swatch('#292524') },
    });
  }
  return board.id;
}

async function setBalance(email: string, target: number) {
  const user = await db().user.findUnique({ where: { email }, select: { id: true } });
  const current = await balanceOf(email);
  if (current !== target) {
    await db().creditLedger.create({ data: { user_id: user!.id, delta: target - current, reason: 'grant', note: 'test' } });
  }
}

test.describe('cost before a render', () => {
  test('the board prices the next render and shows the balance', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email);
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('tab', { name: /Elements/ }).click();

    const cost = page.getByTestId('render-cost');
    await expect(cost).toContainText('3 frames on Nano Banana 3: 6 credits.');
    await expect(cost).toContainText('You have 70.');
    await expect(cost).toHaveAttribute('data-short', 'false');
    await expect(page.getByTestId('render-cost-top-up')).toHaveCount(0);
  });

  test('a part-rendered board prices only the frames left', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email, 1);
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('tab', { name: /Elements/ }).click();

    await expect(page.getByTestId('look-panel')).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('render-cost')).toContainText('2 frames on Nano Banana 3: 4 credits.');
  });

  test('the price follows the model, and the picker says what a board costs on each', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email);
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('tab', { name: /Elements/ }).click();

    await page.getByTestId('image-model').click();
    const pro = page.getByTestId('image-model-option-gemini-3-pro-image');
    await pro.hover();
    // The best model carries the mark, and a new board starts on it.
    await expect(page.getByTestId('image-model-option-gemini-nano-banana-3')).toContainText('Recommended');
    await expect(pro).not.toContainText('Recommended');
    await expect(pro).toContainText('4 credits');
    const footer = page.getByTestId('image-model-footer');
    await expect(footer).toContainText('about 112 for a 30-second board, writing included');
    await expect(footer).toContainText('Holds 6 references a frame, 2 more than Nano Banana');
    await pro.click();

    await expect(page.getByTestId('render-cost')).toContainText('3 frames on Nano Banana Pro: 12 credits.');
  });

  test('short of credits, the board offers the pack that covers it', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email);
    await setBalance(email, 1);
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('tab', { name: /Elements/ }).click();

    const cost = page.getByTestId('render-cost');
    await expect(cost).toHaveAttribute('data-short', 'true');
    await expect(cost).toContainText('You have 1.');
    await page.getByTestId('render-cost-top-up').click();

    await expect(page.getByTestId('workspace-notice')).toContainText('This needs 6 credits and you have 1.');
    const packs = page.getByTestId('top-up-packs');
    await expect(packs).toBeVisible();
    await expect(page.getByTestId('pack-small')).toHaveAttribute('data-picked', 'true');
    await expect(page.getByTestId('pack-small')).toContainText('Covers this');
    // No Stripe key in this suite: offered, explained, and not clickable.
    await expect(page.getByTestId('top-up-off')).toBeVisible();
    await expect(page.getByTestId('pack-small')).toBeDisabled();
  });

  test('a refused render opens the same packs', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email);
    await setBalance(email, 0);
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('tab', { name: /Elements/ }).click();

    await page.getByTestId('render-board').click();

    // The first call to a route in a fresh dev server compiles it, which is slow.
    await expect(page.getByTestId('workspace-notice')).toContainText('Not enough credits. This needs 6 and you have 0.', { timeout: 25_000 });
    await expect(page.getByTestId('pack-small')).toHaveAttribute('data-picked', 'true');
    expect(await balanceOf(email)).toBe(0);
  });

  test('back from checkout, the board waits for the credits and says when they land', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email);
    const user = await db().user.findUnique({ where: { email }, select: { id: true } });
    // What the pack button notes on the way out to Stripe.
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem('seeded')) {
        window.sessionStorage.setItem('loomer:balance-before-purchase', '70');
        window.sessionStorage.setItem('seeded', '1');
      }
    });

    await page.goto(`/storyboard/${id}?purchase=success`);
    const notice = page.getByTestId('workspace-notice');
    await expect(notice).toContainText('Payment received. Adding your credits.');
    await expect(page).toHaveURL(new RegExp(`/storyboard/${id}$`));

    // The webhook lands.
    await db().creditLedger.create({
      data: { user_id: user!.id, delta: 150, reason: 'purchase', payment_ref: `stripe:pi_e2e_${Date.now()}` },
    });

    await expect(notice).toContainText('Credits added. Carry on where you left off.');
    await page.getByRole('tab', { name: /Elements/ }).click();
    await expect(page.getByTestId('render-cost')).toContainText('You have 220.');
  });

  test('a cancelled checkout says nothing was charged', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const id = await seedBoard(email);
    await page.goto(`/storyboard/${id}?purchase=cancelled`);
    await expect(page.getByTestId('workspace-notice')).toContainText('Checkout cancelled. Nothing was charged.');
    expect(await balanceOf(email)).toBe(70);
  });
});

test.describe('the billing page', () => {
  test('packs say what they buy, and one is picked out', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    await page.goto('/billing');

    await expect(page.getByTestId('pack-small')).toContainText('Starter');
    await expect(page.getByTestId('pack-small')).toContainText('About 2 boards');
    const medium = page.getByTestId('pack-medium');
    await expect(medium).toHaveAttribute('data-picked', 'true');
    await expect(medium).toContainText('25 credits free');
    await expect(medium).toContainText('About 6 boards');
    await expect(page.getByTestId('pack-large')).toContainText('100 credits free');
    await expect(page.getByTestId('pack-large')).toContainText('About 13 boards');
  });

  test('the balance is put in boards, and each model in what a board costs', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    await page.goto('/billing');

    // The welcome credits are one 30-second board on the model a board starts on.
    await expect(page.getByTestId('balance-boards')).toContainText('Enough for about 1 board on Nano Banana 3.');
    await expect(page.getByTestId('price-gemini-2.5-flash-image')).toContainText('about 40 a board');
    await expect(page.getByTestId('price-gemini-nano-banana-3')).toContainText('about 64 a board');
    await expect(page.getByTestId('price-gemini-3-pro-image')).toContainText('about 112 a board');
    await expect(page.getByText('A board here means a 30-second film: 12 frames and 6 characters')).toBeVisible();

    await setBalance(email, 20);
    await page.reload();
    await expect(page.getByTestId('balance-boards')).toContainText('Not enough for a full board. A 30-second one uses about 64.');

    await setBalance(email, 200);
    await page.reload();
    await expect(page.getByTestId('balance-boards')).toContainText('Enough for about 3 boards on Nano Banana 3.');
  });

  test('back from checkout, the page waits for the credits and redraws', async ({ page }) => {
    const email = uniqueEmail();
    await signUp(page, email);
    const user = await db().user.findUnique({ where: { email }, select: { id: true } });
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem('seeded')) {
        window.sessionStorage.setItem('loomer:balance-before-purchase', '70');
        window.sessionStorage.setItem('seeded', '1');
      }
    });

    await page.goto('/billing?purchase=success');
    const notice = page.getByTestId('purchase-notice');
    await expect(notice).toContainText('Payment received. Adding your credits.');

    await db().creditLedger.create({
      data: { user_id: user!.id, delta: 400, reason: 'purchase', payment_ref: `stripe:pi_e2e_${Date.now()}` },
    });

    await expect(notice).toContainText('Credits added.');
    await expect(page.getByTestId('balance-boards')).toContainText('Enough for about 7 boards');
  });

  test('checkout refuses to send a buyer back to another site', async ({ page }) => {
    await signUp(page, uniqueEmail());
    // With no Stripe key the route stops before building a URL, which is the
    // state production is in until the keys are set. The path check itself is
    // covered in scripts/board-cost-test.ts.
    const res = await page.request.post('/api/billing/checkout', {
      data: { pack: 'small', returnTo: 'https://evil.example/pay' },
    });
    expect([503, 200]).toContain(res.status());
    if (res.status() === 200) {
      const body = await res.json() as { url?: string };
      expect(body.url ?? '').not.toContain('evil.example');
    }
  });
});
