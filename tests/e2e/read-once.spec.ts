import { test, expect, type Page } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard } from './helpers';

/**
 * A board is read (parsed) by one request at a time, and paid for once. The
 * same board asked for twice at once, by a second tab or a page reloaded part
 * way through writing, used to be read and charged for each time.
 */

const FAKE = `http://127.0.0.1:${process.env.FAKE_ANTHROPIC_PORT ?? 3199}`;

/** How many times a board's read has been charged, net of refunds. */
async function readsCharged(id: string): Promise<number> {
  const rows = await db().creditLedger.findMany({
    where: { storyboard_id: id, note: { in: ['Script parse', 'Parse failed'] } },
    select: { delta: true },
  });
  return rows.reduce((n, r) => n - r.delta, 0) / 2;
}

/** Ledger rows of any kind against a board: none means nothing was charged, even briefly. */
const ledgerRows = (id: string) => db().creditLedger.count({ where: { storyboard_id: id } });

/**
 * A dev server compiles a route on its first request, which can take longer
 * than these tests hold a claim for. One throwaway request gets that done.
 */
async function warmUp(page: Page) {
  await page.request.post('/api/storyboard/00000000-0000-4000-8000-000000000000/parse');
}

async function generate(page: Page): Promise<string> {
  await page.goto('/');
  await page.getByPlaceholder(/INT\. PIER/).fill('A man notices things. [[shots:4]]');
  await page.getByRole('button', { name: /Generate storyboard/ }).click();
  await page.waitForURL(/\/storyboard\/[0-9a-f-]{36}/);
  await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });
  return /\/storyboard\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

test.setTimeout(120_000);

test.beforeEach(async () => {
  await fetch(`${FAKE}/__reset`, { method: 'POST' });
});

test.describe('reading a board once', () => {
  test('a request that arrives during a read waits for it and is not charged', async ({ page }) => {
    const email = uniqueEmail('read');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await warmUp(page);
    // Another request holds the board.
    await db().storyboard.update({ where: { id }, data: { parse_started_at: new Date() } });

    const waiting = page.request.post(`/api/storyboard/${id}/parse`);
    // That read finishes: its result is on the board and its claim is gone.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await db().storyboard.update({ where: { id }, data: { parse_started_at: null } });

    const res = await waiting;
    expect(res.ok()).toBeTruthy();
    const body = await res.text();
    expect(body).toContain('"type":"done"');
    expect(body).toContain('Seeded board');
    // It did not read the board itself.
    expect(body).not.toContain('"type":"progress"');
    expect(await ledgerRows(id)).toBe(0);
  });

  test('and is told when that read failed', async ({ page }) => {
    const email = uniqueEmail('read');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    await warmUp(page);
    await db().storyboard.update({ where: { id }, data: { parse_started_at: new Date(), status: 'FAILED' } });

    const waiting = page.request.post(`/api/storyboard/${id}/parse`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await db().storyboard.update({ where: { id }, data: { parse_started_at: null } });

    const body = await (await waiting).text();
    expect(body).toContain('"type":"error"');
    expect(body).not.toContain('"type":"progress"');
    expect(await ledgerRows(id)).toBe(0);
  });

  test('two reads at once are paid for once, and a claim left by a dead read lapses', async ({ page }) => {
    const email = uniqueEmail('read');
    await signUp(page, email);
    const id = await generate(page);
    expect(await readsCharged(id)).toBe(1);

    const [a, b] = await Promise.all([
      page.request.post(`/api/storyboard/${id}/parse`),
      page.request.post(`/api/storyboard/${id}/parse`),
    ]);
    expect(await a.text()).toContain('"type":"done"');
    expect(await b.text()).toContain('"type":"done"');
    expect(await readsCharged(id)).toBe(2);
    // The read lets go of the board when it ends.
    const after = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { parse_started_at: true } });
    expect(after.parse_started_at).toBeNull();

    // A read that was killed never clears its claim. An old one is ignored.
    await db().storyboard.update({ where: { id }, data: { parse_started_at: new Date(Date.now() - 20 * 60_000) } });
    const later = await page.request.post(`/api/storyboard/${id}/parse`);
    expect(await later.text()).toContain('"type":"done"');
    expect(await readsCharged(id)).toBe(3);
  });

  test('with too few credits the board is let go of, so a top-up can read it', async ({ page }) => {
    const email = uniqueEmail('read');
    await signUp(page, email);
    const { id } = await seedStoryboard(email);
    const user = await db().user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    const balance = (await db().creditLedger.aggregate({ where: { user_id: user.id }, _sum: { delta: true } }))._sum.delta ?? 0;
    await db().creditLedger.create({ data: { user_id: user.id, delta: 1 - balance, reason: 'grant', note: 'test' } });

    const res = await page.request.post(`/api/storyboard/${id}/parse`);
    expect(res.status()).toBe(402);
    const after = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { parse_started_at: true } });
    expect(after.parse_started_at).toBeNull();
  });
});
