import { test, expect, type Page } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard } from './helpers';

/**
 * The two-pass writing pipeline, end to end, against a stand-in model.
 *
 * These tests cover the plumbing — the plan, the parallel shot requests, the
 * retries, the checkpoint, resume — which is everything that can go wrong
 * without a model being at fault. They say nothing about what a real model
 * writes. See tests/e2e/fake-anthropic.ts for the directives used below.
 */

const FAKE = `http://127.0.0.1:${process.env.FAKE_ANTHROPIC_PORT ?? 3199}`;

type LogEntry = {
  kind: 'plan' | 'shots' | 'single' | 'tool';
  tool?: string;
  shots?: number[];
  status: number;
  systemCache: string | null;
  userCache: (string | null)[];
  contextHash: string;
  at: number;
};

async function modelLog(): Promise<LogEntry[]> {
  return (await fetch(`${FAKE}/__log`)).json() as Promise<LogEntry[]>;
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

function shotNumbers(markdown: string): number[] {
  return [...markdown.matchAll(/^### Shot (\d+)/gm)].map((m) => Number(m[1]));
}

// A full write-and-parse, with dev-server compiles on first use.
test.setTimeout(120_000);

test.beforeEach(async ({ page }) => {
  await fetch(`${FAKE}/__reset`, { method: 'POST' });
  await signUp(page, uniqueEmail('writing'));
});

test.describe('two-pass writing', () => {
  test('writes the shots in parallel groups and assembles them in order', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:14]] [[locations:3]] [[slow:15]]');
    const id = await boardId(page);

    // All three steps are listed from the start, each with a time.
    const steps = page.getByTestId('pipeline-steps');
    await expect(steps.locator('li')).toHaveCount(3);
    await expect(page.getByTestId('step-countdown')).toContainText(/≈ \d+:\d\d|0:00/);
    await expect(page.getByTestId('overall-countdown')).toContainText('Shot list ready in');

    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({
      where: { id },
      select: { source_markdown: true, status: true, shot_count: true, writing_plan: true, title: true },
    });
    expect(board.title).toBe('The Test Film');
    expect(shotNumbers(board.source_markdown)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    expect(board.shot_count).toBe(14);
    // The planning note is for the shot writers and never ships.
    expect(board.source_markdown).not.toContain('Scene geography');
    expect(board.writing_plan).toContain('Scene geography');
    // The template's order: bible, shot list, blocks, audit.
    const md = board.source_markdown;
    expect(md.indexOf('## Continuity Bible')).toBeLessThan(md.indexOf('## Shot list summary'));
    expect(md.indexOf('## Shot list summary')).toBeLessThan(md.indexOf('## Per-shot blocks'));
    expect(md.indexOf('## Per-shot blocks')).toBeLessThan(md.indexOf('## Followability audit'));

    const log = await modelLog();
    expect(log.filter((e) => e.kind === 'plan')).toHaveLength(1);
    const shotRequests = log.filter((e) => e.kind === 'shots');
    // Three locations, 14 shots: one writer per location.
    expect(shotRequests).toHaveLength(3);
    expect(shotRequests.flatMap((e) => e.shots ?? []).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 14 }, (_, i) => i + 1),
    );
    // A location's shots stay with one writer even though they are intercut.
    for (const request of shotRequests) {
      expect(new Set((request.shots ?? []).map((n) => (n - 1) % 3)).size).toBe(1);
    }
    // The shared context is cached for an hour and is identical for every group.
    for (const request of shotRequests) {
      expect(request.systemCache).toBe('1h');
      expect(request.userCache).toEqual(['1h', null]);
    }
    expect(new Set(shotRequests.map((e) => e.contextHash)).size).toBe(1);
    // Warm start: the first group is alone until it has begun writing.
    expect(shotRequests[1]!.at).toBeGreaterThan(shotRequests[0]!.at);
  });

  test('asks again for a shot a group left out', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:8]] [[drop:5]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { source_markdown: true } });
    expect(shotNumbers(board.source_markdown)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    // The retry asks for the missing shot alone, not the whole group again.
    const retries = (await modelLog()).filter((e) => e.kind === 'shots' && e.shots?.length === 1);
    expect(retries.map((e) => e.shots)).toEqual([[5]]);
  });

  test('recovers from a rate limit', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:8]] [[ratelimit]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { source_markdown: true } });
    expect(shotNumbers(board.source_markdown)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await modelLog()).some((e) => e.status === 429)).toBe(true);
  });

  test('offers a choice when a shot cannot be written, and stops the board before the gap', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:8]] [[dead:6]]');
    const id = await boardId(page);

    const panel = page.getByTestId('writing-incomplete');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel).toContainText('1 of 8 shots could not be written');
    await expect(panel).toContainText('06');

    // Everything else was kept.
    const groups = await db().writingGroup.findMany({ where: { storyboard_id: id } });
    const written = groups.flatMap((g) => shotNumbers(g.markdown)).sort((a, b) => a - b);
    expect(written).toEqual([1, 2, 3, 4, 5, 7, 8]);

    await panel.getByRole('button', { name: /Continue with shots 01–05/ }).click();
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { source_markdown: true } });
    expect(shotNumbers(board.source_markdown)).toEqual([1, 2, 3, 4, 5]);
    // The audit describes the full plan, so it is left off a short board.
    expect(board.source_markdown).not.toContain('## Followability audit');
  });

  test('falls back to one pass when the shot list cannot be read', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:6]] [[notable]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({
      where: { id },
      select: { source_markdown: true, writing_plan: true },
    });
    expect(shotNumbers(board.source_markdown)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(board.writing_plan).toBeNull();
    const log = await modelLog();
    expect(log.filter((e) => e.kind === 'shots')).toHaveLength(0);
    expect(log.filter((e) => e.kind === 'single')).toHaveLength(1);
  });

  test('accepts a plan that wrote the shots anyway', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:6]] [[runaway]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { source_markdown: true } });
    expect(shotNumbers(board.source_markdown)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(board.source_markdown).not.toContain('Scene geography');
    expect((await modelLog()).filter((e) => e.kind === 'shots')).toHaveLength(0);
  });

  test('picks up where it stopped when the tab is reopened', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:12]] [[locations:3]] [[slow:300]]');
    const id = await boardId(page);

    // Leave once the first group is saved and the others are mid-write.
    await expect
      .poll(async () => (await db().writingGroup.findMany({ where: { storyboard_id: id, status: 'done' } })).length, { timeout: 60_000 })
      .toBeGreaterThan(0);
    await page.goto('/list');
    await page.goto(`/storyboard/${id}`);

    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 90_000 });

    const board = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { source_markdown: true } });
    expect(shotNumbers(board.source_markdown)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    // The plan was written once; reopening did not start the board again.
    const log = await modelLog();
    expect(log.filter((e) => e.kind === 'plan')).toHaveLength(1);
    // Groups that were mid-write when the tab closed finished on the server.
    // The reopened tab waited for them instead of paying for them twice.
    expect(log.filter((e) => e.kind === 'shots')).toHaveLength(3);
  });
});

test.describe('bible checkpoint', () => {
  test('pauses at the bible, and an edit reaches the plan the shots are written from', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('review-bible-toggle').check();
    await page.getByPlaceholder(/INT\. PIER/).fill('A man notices things. [[shots:6]]');
    await page.getByRole('button', { name: /Generate storyboard/ }).click();
    const id = await boardId(page);

    const review = page.getByTestId('plan-review');
    await expect(review).toBeVisible({ timeout: 60_000 });
    await expect(review).toContainText('6 shots planned');
    // Nothing is written until the user says so.
    expect((await modelLog()).filter((e) => e.kind === 'shots')).toHaveLength(0);

    const card = review.locator('[data-entity="CHAR-MAN"]');
    await card.getByRole('button', { name: 'Edit CHAR-MAN' }).click();
    await card.getByRole('textbox').fill('A man of 52 with a shaved head and round tortoiseshell glasses.');
    await card.getByRole('button', { name: 'Save CHAR-MAN' }).click();
    await review.getByTestId('plan-continue').click();

    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const board = await db().storyboard.findUniqueOrThrow({
      where: { id },
      select: { source_markdown: true, writing_plan: true, parsed_json: true },
    });
    expect(board.writing_plan).toContain('shaved head and round tortoiseshell glasses');
    expect(board.source_markdown).toContain('shaved head and round tortoiseshell glasses');
    expect(board.source_markdown).not.toContain('short grey-flecked hair, a trimmed beard and a thin scar through his left eyebrow, wearing a navy overshirt.\n\n#### CHAR-WOMAN');
    expect(shotNumbers(board.source_markdown)).toEqual([1, 2, 3, 4, 5, 6]);
    const parsed = board.parsed_json as { characters: { id: string; full_description: string }[] };
    expect(parsed.characters.find((c) => c.id === 'CHAR-MAN')?.full_description).toContain('shaved head');
  });

  test('the plan cannot be changed once shots are written', async ({ page }) => {
    await start(page, 'A man notices things. [[shots:6]]');
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });

    const res = await page.request.patch(`/api/storyboard/${id}/writing`, { data: { plan: '# Other\n\n## Shot list summary\n\nnone' } });
    expect(res.status()).toBe(409);
  });
});

test.describe('continuing from an earlier board', () => {
  test('carries the bible into the plan and the approved stills onto the new board', async ({ page }) => {
    const email = uniqueEmail('carry');
    await signUp(page, email);
    const earlier = await seedStoryboard(email, 'Part one');
    // Give the earlier board the same man the test model writes, with an approved still.
    const parsed = (await db().storyboard.findUniqueOrThrow({ where: { id: earlier.id }, select: { parsed_json: true } }))
      .parsed_json as { characters: { id: string; name: string; full_description: string }[] };
    parsed.characters[0] = { ...parsed.characters[0]!, id: 'CHAR-MAN', name: 'The Man', full_description: 'CARRIED: a man of 44 with a broken nose.' };
    await db().storyboard.update({ where: { id: earlier.id }, data: { parsed_json: parsed as unknown as object } });
    await db().referenceStill.create({
      data: {
        storyboard_id: earlier.id, entity_id: 'CHAR-MAN', status: 'done',
        candidates: ['https://example.test/a.png', 'https://example.test/b.png'],
        selected: 'https://example.test/b.png',
      },
    });

    await page.goto('/');
    await page.getByTestId('continue-from').selectOption(earlier.id);
    await page.getByPlaceholder(/INT\. PIER/).fill('A man notices more things. [[shots:6]]');
    await page.getByRole('button', { name: /Generate storyboard/ }).click();
    const id = await boardId(page);
    await expect(page.getByTestId('board-loaded')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Carried 1 approved reference still/)).toBeVisible();

    const still = await db().referenceStill.findUniqueOrThrow({
      where: { storyboard_id_entity_id: { storyboard_id: id, entity_id: 'CHAR-MAN' } },
    });
    expect(still.selected).toBe('https://example.test/b.png');
    expect(still.status).toBe('done');
    // Entities the earlier board doesn't have get nothing.
    expect(await db().referenceStill.count({ where: { storyboard_id: id } })).toBe(1);
  });

  test("another user's board cannot be continued from", async ({ page, browser }) => {
    const owner = uniqueEmail('owner');
    const ownerContext = await browser.newContext();
    await signUp(await ownerContext.newPage(), owner);
    const theirs = await seedStoryboard(owner, 'Not yours');
    await ownerContext.close();

    const res = await page.request.post('/api/storyboard', {
      data: { script: 'A man notices things.', continueFrom: theirs.id },
    });
    expect(res.status()).toBe(404);

    const mine = await page.request.post('/api/storyboard', { data: { script: 'x [[shots:2]]', mode: 'single' } });
    expect(mine.ok()).toBe(true);
  });
});
