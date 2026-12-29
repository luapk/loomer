import { test, expect, type Page } from '@playwright/test';
import { db, signUp, uniqueEmail, balanceOf } from './helpers';

/**
 * What writing a board costs, and what happens when the balance won't cover
 * it: two credits to plan, one for each shot written, nothing for a shot that
 * does not come back. The model is a stand-in; see fake-anthropic.ts.
 */

const FAKE = `http://127.0.0.1:${process.env.FAKE_ANTHROPIC_PORT ?? 3199}`;
const PLAN = 2;
const READ = 2;

async function modelLog(): Promise<{ kind: string }[]> {
  return (await fetch(`${FAKE}/__log`)).json() as Promise<{ kind: string }[]>;
}

async function member(page: Page) {
  const email = uniqueEmail('wcred');
  await signUp(page, email);
  const user = await db().user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { email, uid: user.id };
}

/** Puts the balance at exactly `target` with one ledger row. */
async function setBalance(email: string, uid: string, target: number) {
  const current = await balanceOf(email);
  if (current !== target) {
    await db().creditLedger.create({ data: { user_id: uid, delta: target - current, reason: 'grant', note: 'test' } });
  }
}

async function start(page: Page, script: string) {
  await page.goto('/');
  await page.getByPlaceholder(/INT\. PIER/).fill(script);
  await page.getByRole('button', { name: /Generate storyboard/ }).click();
}

async function boardId(page: Page): Promise<string> {
  await page.waitForURL(/\/storyboard\/[0-9a-f-]{36}/);
  return /\/storyboard\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

/** Credits spent on writing a board, net of refunds, from its ledger rows. */
async function spentOnWriting(id: string): Promise<{ plan: number; shots: number }> {
  const rows = await db().creditLedger.findMany({ where: { storyboard_id: id }, select: { delta: true, note: true } });
  // Subtracting from zero, so nothing spent reads as 0 and not -0.
  const sum = (match: RegExp) => rows.filter((r) => match.test(r.note ?? '')).reduce((n, r) => n - r.delta, 0);
  return { plan: sum(/^Board plan/), shots: sum(/shots? (not )?written$/) };
}

test.setTimeout(120_000);

test.beforeEach(async () => {
  await fetch(`${FAKE}/__reset`, { method: 'POST' });
});

test.describe('what writing costs', () => {
  test('the price is on the page before anything is written', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 30);
    await page.goto('/');
    await expect(page.getByTestId('writing-cost')).toContainText(
      'Writing costs 2 credits to plan the board, then 1 credit a shot: about 14 for a 30-second script. You have 30.',
    );
  });

  test('a board costs its plan, then a credit a shot', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 30);
    await start(page, 'A man notices things. [[shots:8]] [[locations:2]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    expect(await spentOnWriting(id)).toEqual({ plan: PLAN, shots: 8 });
    expect(await balanceOf(email)).toBe(30 - PLAN - 8 - READ);

    // The billing page files these under writing, not rendering.
    await page.goto('/billing');
    await expect(page.getByText('Writing', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('price-plan')).toContainText('2 credits');
    await expect(page.getByTestId('price-shots')).toContainText('1 credit a shot');
  });

  test('a shot that never comes back is not paid for', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 30);
    await start(page, 'A man notices things. [[shots:8]] [[dead:6]]');
    const id = await boardId(page);
    await expect(page.getByTestId('writing-incomplete')).toContainText('1 of 8 shots could not be written', { timeout: 60_000 });

    // Asked for three times, charged and handed back each time.
    expect(await spentOnWriting(id)).toEqual({ plan: PLAN, shots: 7 });
    expect(await balanceOf(email)).toBe(30 - PLAN - 7);
  });

  test('a board written in one pass is charged for its shots when it lands', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 30);
    await start(page, 'A man notices things. [[shots:6]] [[notable]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    expect(await spentOnWriting(id)).toEqual({ plan: PLAN, shots: 6 });
    expect(await balanceOf(email)).toBe(30 - PLAN - 6 - READ);
  });

  test('a one-pass board the balance cannot cover takes what is there and no more', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 5);
    const res = await page.request.post('/api/storyboard', { data: { script: 'x [[shots:6]]', mode: 'single' } });
    expect(res.ok()).toBe(true);
    await res.text(); // the stream runs to its end

    expect(await balanceOf(email)).toBe(0);
  });
});

test.describe('short of credits', () => {
  test('with too little to plan, nothing is written and the script is kept', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 1);
    await page.goto('/');
    await expect(page.getByTestId('writing-cost')).toHaveAttribute('data-short', 'true');

    const script = 'A man notices things. [[shots:8]]';
    await page.getByPlaceholder(/INT\. PIER/).fill(script);
    await page.getByRole('button', { name: /Generate storyboard/ }).click();

    const notice = page.getByTestId('workspace-notice');
    await expect(notice).toContainText('This needs 2 and you have 1', { timeout: 25_000 });
    await expect(notice.getByTestId('top-up-packs')).toBeVisible();
    await expect(page.getByPlaceholder(/INT\. PIER/)).toHaveValue(script);

    expect(await balanceOf(email)).toBe(1);
    expect(await db().storyboard.count({ where: { user_id: uid } })).toBe(0);
    expect(await modelLog()).toHaveLength(0);

    // The script survives the trip to checkout and back.
    await page.goto('/?purchase=cancelled');
    await expect(page.getByPlaceholder(/INT\. PIER/)).toHaveValue(script);
  });

  test('short of the shots, it stops before writing any, then carries on once topped up', async ({ page }) => {
    const { email, uid } = await member(page);
    // Enough for the plan, and then less than any one scene needs.
    await setBalance(email, uid, 5);
    await start(page, 'A man notices things. [[shots:8]] [[locations:1]]');
    const id = await boardId(page);

    const panel = page.getByTestId('writing-incomplete');
    await expect(panel).toContainText('8 of 8 shots still to write', { timeout: 60_000 });
    const notice = page.getByTestId('workspace-notice');
    await expect(notice).toContainText('Writing 8 shots needs 8 credits and you have 3.');
    await expect(notice.getByTestId('top-up-packs')).toBeVisible();

    // The plan was paid for; no shot was asked for.
    expect(await spentOnWriting(id)).toEqual({ plan: PLAN, shots: 0 });
    expect((await modelLog()).filter((e) => e.kind === 'shots')).toHaveLength(0);

    // The server holds the same line, whatever the page does.
    const refused = await page.request.post(`/api/storyboard/${id}/write-shots`, { data: { index: 0 } });
    expect(refused.status()).toBe(402);
    const first = await db().writingGroup.findUniqueOrThrow({
      where: { storyboard_id_index: { storyboard_id: id, index: 0 } },
      select: { shot_numbers: true },
    });
    expect(first.shot_numbers.length).toBeGreaterThan(3);
    expect(await refused.json()).toMatchObject({
      code: 'INSUFFICIENT_CREDITS', required: first.shot_numbers.length, balance: 3,
    });
    expect(await balanceOf(email)).toBe(3);

    await setBalance(email, uid, 14);
    await panel.getByTestId('writing-resume').click();
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });
    expect(await spentOnWriting(id)).toEqual({ plan: PLAN, shots: 8 });
    expect(await balanceOf(email)).toBe(14 - 8 - READ);
  });

  test('at the cast checkpoint the shots are priced against the balance', async ({ page }) => {
    const { email, uid } = await member(page);
    await setBalance(email, uid, 30);
    await page.goto('/');
    await page.getByTestId('review-bible-toggle').check();
    await page.getByPlaceholder(/INT\. PIER/).fill('A man notices things. [[shots:8]]');
    await page.getByRole('button', { name: /Generate storyboard/ }).click();

    await expect(page.getByTestId('plan-cost')).toContainText('8 shots to write: 8 credits. You have 28.', { timeout: 60_000 });
  });
});
