import { test, expect, type Page } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard, minimalParsedJson } from './helpers';

/**
 * Which cuts the continuity check looks at, and what it is shown. The model is
 * a stand-in: these tests are about what the app sends and what it does with
 * the answer, not about whether a model can see a continuity error.
 */

const FAKE = `http://127.0.0.1:${process.env.FAKE_ANTHROPIC_PORT ?? 3199}`;
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

type Check = { kind: string; cut?: boolean; images?: number; references?: string[]; shots?: number[]; text?: string };

async function checks(page: Page): Promise<Check[]> {
  const res = await page.request.get(`${FAKE}/__log`);
  return ((await res.json()) as Check[]).filter((e) => e.kind === 'continuity');
}

async function seedRendered(email: string, plan: { location: string; descriptor?: string; rendered?: boolean }[]) {
  const board = await seedStoryboard(email, 'Continuity');
  const base = minimalParsedJson('Continuity');
  const first = base.shots[0]!;
  const parsed = {
    ...base,
    total_shots: plan.length,
    characters: [{ ...base.characters[0]!, id: 'CHAR-MAN', name: 'The Man — our dentist' }],
    locations: [...new Set(plan.map((p) => p.location))].map((id) => ({ ...base.locations[0]!, id, name: `Place ${id}` })),
    props: [{
      id: 'PROP-ROPE', name: 'Rope', full_description: 'A rope.', reference_still_prompt: 'A rope.',
      state_transitions: 'Shots 1-2: binding his wrists.',
    }],
    shots: plan.map((p, i) => ({
      ...first,
      shot_number: i + 1,
      descriptor: p.descriptor ?? `Beat ${i + 1}`,
      continuity: { ...first.continuity, characters: ['CHAR-MAN'], location_id: p.location },
    })),
  };
  await db().storyboard.update({ where: { id: board.id }, data: { parsed_json: parsed as unknown as object, shot_count: plan.length } });
  await db().referenceStill.create({
    data: { storyboard_id: board.id, entity_id: 'CHAR-MAN', status: 'done', candidates: [png], selected: png },
  });
  for (const [i, p] of plan.entries()) {
    if (p.rendered === false) continue;
    await db().shotFrame.create({ data: { storyboard_id: board.id, shot_number: i + 1, status: 'done', url: png } });
  }
  return board.id;
}

test.describe('continuity check', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(async ({ page }) => { await page.request.post(`${FAKE}/__reset`); });

  test('checks every cut of an intercut sequence, which has no multi-shot scene', async ({ page }) => {
    const email = uniqueEmail('intercut');
    await signUp(page, email);
    const id = await seedRendered(email, [{ location: 'A' }, { location: 'B' }, { location: 'A' }, { location: 'B' }]);

    const res = await page.request.post(`/api/storyboard/${id}/check-continuity`);
    expect(res.status()).toBe(200);
    const body = await res.json() as { checked_cuts: number; checked_shots: number; issues: { shot_number: number; type: string }[]; summary: string };
    expect(body.checked_cuts).toBe(3);
    expect(body.checked_shots).toBe(4);

    const sent = await checks(page);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.cut).toBe(true);
    // Each frame once, plus the man's approved still to compare him against.
    expect(sent[0]!.shots).toEqual([1, 2, 3, 4]);
    expect(sent[0]!.images).toBe(5);
    expect(sent[0]!.references).toEqual(['The Man']);
    expect(sent[0]!.text).toContain('shot 1 → shot 2; shot 2 → shot 3; shot 3 → shot 4');

    // The finding on a shot the model was never shown is thrown away.
    expect(body.issues.map((i) => i.shot_number)).toEqual([4]);
    expect(body.summary).toContain('3 cuts');
  });

  test('checks a scene for geography and the cut out of it for what carries over', async ({ page }) => {
    const email = uniqueEmail('scenecut');
    await signUp(page, email);
    const id = await seedRendered(email, [{ location: 'A' }, { location: 'A' }, { location: 'B' }]);

    const res = await page.request.post(`/api/storyboard/${id}/check-continuity`);
    const body = await res.json() as { checked_cuts: number; issues: { shot_number: number }[] };
    expect(body.checked_cuts).toBe(2);

    const sent = await checks(page);
    const scene = sent.find((c) => !c.cut)!;
    const cut = sent.find((c) => c.cut)!;
    expect(sent).toHaveLength(2);
    expect(scene.shots).toEqual([1, 2]);
    expect(cut.shots).toEqual([2, 3]);
    // What must be true in the shot travels with the frame.
    expect(scene.text).toMatch(/binding his wrists/);
    expect(body.issues.map((i) => i.shot_number)).toEqual([2, 3]);

    const stored = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { continuity_report: true } });
    expect((stored.continuity_report as { checked_cuts: number }).checked_cuts).toBe(2);
  });

  test('steps over a frame that has not been rendered', async ({ page }) => {
    const email = uniqueEmail('gap');
    await signUp(page, email);
    const id = await seedRendered(email, [{ location: 'A' }, { location: 'B', rendered: false }, { location: 'C' }]);
    const res = await page.request.post(`/api/storyboard/${id}/check-continuity`);
    expect(((await res.json()) as { checked_cuts: number }).checked_cuts).toBe(1);
    expect((await checks(page))[0]!.shots).toEqual([1, 3]);
  });

  test('says so when part of the check could not be run', async ({ page }) => {
    const email = uniqueEmail('partial');
    await signUp(page, email);
    const id = await seedRendered(email, [{ location: 'A', descriptor: 'FAILCHECK' }, { location: 'A' }, { location: 'B' }]);
    const res = await page.request.post(`/api/storyboard/${id}/check-continuity`);
    expect(res.status()).toBe(200);
    const body = await res.json() as { failed_checks: number; summary: string; issues: { shot_number: number }[] };
    expect(body.failed_checks).toBe(1);
    expect(body.summary).toContain('1 of 2 checks could not be run');
    // The check that did run still reports.
    expect(body.issues.map((i) => i.shot_number)).toEqual([3]);
  });

  test('one rendered frame is nothing to compare', async ({ page }) => {
    const email = uniqueEmail('lone');
    await signUp(page, email);
    const id = await seedRendered(email, [{ location: 'A' }, { location: 'B', rendered: false }]);
    const res = await page.request.post(`/api/storyboard/${id}/check-continuity`);
    expect(((await res.json()) as { checked_cuts: number }).checked_cuts).toBe(0);
    expect(await checks(page)).toHaveLength(0);
  });
});
