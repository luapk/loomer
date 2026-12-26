import { test, expect, type Page } from '@playwright/test';
import { db, signUp, uniqueEmail, seedStoryboard, minimalParsedJson } from './helpers';

/**
 * Editing a rendered frame. No image model is involved: the frames are seeded,
 * and everything asserted here is what the board records, not what a model
 * would draw.
 */

const swatch = (colour: string, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="${colour}"/><text x="16" y="100" font-size="28" fill="white" font-family="sans-serif">${label}</text></svg>`,
  )}`;

/** Three shots of one man in one gym, a second man and a prop available. */
async function seedBoard(email: string) {
  const board = await seedStoryboard(email, 'Frame edit');
  const base = minimalParsedJson('Frame edit');
  const first = base.shots[0]!;
  const shot = (n: number, scale: string, extra: Record<string, unknown> = {}) => ({
    ...first,
    shot_number: n,
    descriptor: `Gym beat ${n}`,
    grammar: { ...first.grammar, scale, screen_direction: 'Neutral' },
    continuity: { ...first.continuity, characters: ['CHAR-MAN'], location_id: 'LOC-GYM' },
    key_frame_prompt: `The man lifts, beat ${n}.`,
    ...extra,
  });
  const parsed = {
    ...base,
    total_shots: 3,
    characters: [
      { ...base.characters[0]!, id: 'CHAR-MAN', name: 'The Man' },
      { ...base.characters[0]!, id: 'CHAR-HEADBAND', name: 'Headband Man' },
      { ...base.characters[0]!, id: 'CHAR-NOSTILL', name: 'Receptionist' },
      { ...base.characters[0]!, id: 'CHAR-VO', name: 'Narrator (voice-over)' },
    ],
    locations: [{ ...base.locations[0]!, id: 'LOC-GYM', name: 'Gym' }],
    props: [{ id: 'PROP-BRUSH', name: 'Toothbrush', full_description: 'A brush.', reference_still_prompt: 'A brush.' }],
    shots: [shot(1, 'WS'), shot(2, 'MS'), shot(3, 'MCU')],
  };
  await db().storyboard.update({
    where: { id: board.id },
    data: { parsed_json: parsed as unknown as object, shot_count: 3 },
  });
  const stills: [string, string][] = [
    ['CHAR-MAN', '#57534e'], ['CHAR-HEADBAND', '#b45309'], ['LOC-GYM', '#0f766e'], ['PROP-BRUSH', '#1d4ed8'],
  ];
  for (const [entityId, colour] of stills) {
    const url = swatch(colour, entityId);
    await db().referenceStill.create({
      data: { storyboard_id: board.id, entity_id: entityId, status: 'done', candidates: [url], selected: url },
    });
  }
  for (const n of [1, 2, 3]) {
    await db().shotFrame.create({
      data: { storyboard_id: board.id, shot_number: n, status: 'done', url: swatch('#292524', `Shot ${n}`) },
    });
  }
  return board.id;
}

async function openEditor(page: Page, id: string, shot: number) {
  await page.goto(`/storyboard/${id}`);
  await page.getByTestId(`edit-frame-${shot}`).click({ force: true });
  await expect(page.getByTestId('frame-editor')).toBeVisible();
}

const shotOf = async (id: string, n: number) => {
  const row = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { parsed_json: true } });
  const shots = (row.parsed_json as { shots: { shot_number: number; grammar: { scale: string; angle: string }; key_frame_prompt: string; continuity: { characters: string[] } }[] }).shots;
  return shots.find((s) => s.shot_number === n)!;
};

test.describe('frame editor', () => {
  test.setTimeout(90_000);

  test('shows the cast as reference stills, and what is and is not in the frame', async ({ page }) => {
    const email = uniqueEmail('cast');
    await signUp(page, email);
    const id = await seedBoard(email);
    await openEditor(page, id, 2);

    await expect(page.getByTestId('cast-CHAR-MAN')).toHaveAttribute('data-on', 'true');
    await expect(page.getByTestId('cast-CHAR-HEADBAND')).toHaveAttribute('data-on', 'false');
    // A prop rides along on every frame until it is taken out.
    await expect(page.getByTestId('cast-PROP-BRUSH')).toHaveAttribute('data-on', 'true');
    // No approved still means nothing to attach, and the menu says so.
    await expect(page.getByTestId('cast-CHAR-NOSTILL')).toBeDisabled();
    // A voice-over is never in frame, so it is not offered.
    await expect(page.getByTestId('cast-CHAR-VO')).toHaveCount(0);

    await page.getByTestId('cast-CHAR-HEADBAND').click();
    await expect(page.getByTestId('frame-render')).toHaveText(/Save and re-render/);
  });

  test('a cast change is saved to the shot and flags the frame as out of date', async ({ page }) => {
    const email = uniqueEmail('castsave');
    await signUp(page, email);
    const id = await seedBoard(email);
    // The frame was rendered with the man and the brush attached.
    await db().shotFrame.update({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: 2 } },
      data: { inputs: await currentInputs(page, id, 2) },
    });
    await page.goto(`/storyboard/${id}`);
    await expect(page.getByText('Out of date', { exact: true })).toHaveCount(0);

    const res = await page.request.post(`/api/storyboard/${id}/frame-edit`, {
      data: { shotNumber: 2, cast: { characters: ['CHAR-MAN', 'CHAR-HEADBAND'], props: [] } },
    });
    expect(res.status()).toBe(200);

    expect((await shotOf(id, 2)).continuity.characters).toEqual(['CHAR-MAN', 'CHAR-HEADBAND']);
    const frame = await db().shotFrame.findUniqueOrThrow({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: 2 } },
    });
    expect(frame.excluded).toEqual(['PROP-BRUSH']);
    // Nothing was rendered, so the picture is untouched…
    expect(frame.url).toContain('Shot%202');

    // …and the board says it no longer matches.
    await page.reload();
    await expect(page.getByText('Out of date', { exact: true })).toHaveCount(1);
    await page.getByTestId('edit-frame-2').click({ force: true });
    await expect(page.getByTestId('cast-CHAR-HEADBAND')).toHaveAttribute('data-on', 'true');
    await expect(page.getByTestId('cast-PROP-BRUSH')).toHaveAttribute('data-on', 'false');
  });

  test('keeping a one-off variation writes it into the shot and surfaces the clash it creates', async ({ page }) => {
    const email = uniqueEmail('keep');
    await signUp(page, email);
    const id = await seedBoard(email);
    // Shot 2 was re-rendered "tighter" as a one-off: the picture is an MCU,
    // the shot list still says MS.
    const inputs = { ...(await currentInputs(page, id, 2)), note: true, noteIds: ['tighter'] };
    await db().shotFrame.update({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: 2 } },
      data: { inputs },
    });

    await openEditor(page, id, 2);
    await expect(page.getByTestId('unkept-note')).toContainText('Tighter');
    await expect(page.getByTestId('cut-note')).toHaveCount(0);

    await page.getByTestId('keep-variation').click();
    await expect(page.getByTestId('kept-note')).toContainText('Shot size: MS → MCU');

    const shot = await shotOf(id, 2);
    expect(shot.grammar.scale).toBe('MCU');
    expect(shot.key_frame_prompt).toContain('The man lifts, beat 2.');
    expect(shot.key_frame_prompt).toContain('Direction: ');
    const frame = await db().shotFrame.findUniqueOrThrow({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: 2 } },
    });
    expect(frame.prompt_edited).toBe(true);

    // Shot 3 is also an MCU of the same man from the same angle.
    await expect(page.getByTestId('cut-note')).toContainText('shot 03');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('card-cut-note').first()).toContainText('jump cut');
    // The picture already shows the kept framing, so it is not out of date.
    await expect(page.getByText('Out of date', { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('Out of date', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('card-cut-note')).toHaveCount(2);
  });

  test("another user's frame cannot be edited", async ({ page, browser }) => {
    const owner = uniqueEmail('feowner');
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await signUp(ownerPage, owner);
    const id = await seedBoard(owner);
    await ownerContext.close();

    await signUp(page, uniqueEmail('feother'));
    const res = await page.request.post(`/api/storyboard/${id}/frame-edit`, {
      data: { shotNumber: 2, keep: ['low'] },
    });
    expect([403, 404]).toContain(res.status());
    expect((await shotOf(id, 2)).grammar.angle).toBe('Eye-level');
  });

  test('rejects a request that changes nothing', async ({ page }) => {
    const email = uniqueEmail('fenoop');
    await signUp(page, email);
    const id = await seedBoard(email);
    const res = await page.request.post(`/api/storyboard/${id}/frame-edit`, { data: { shotNumber: 2 } });
    expect(res.status()).toBe(400);
  });
});

/**
 * The inputs a frame would record if rendered from the board as it stands,
 * computed by the page's own code so the test and the app cannot disagree.
 */
async function currentInputs(page: Page, id: string, shotNumber: number) {
  const { computeFrameInputs } = await import('../../src/lib/frame-inputs');
  const row = await db().storyboard.findUniqueOrThrow({
    where: { id }, select: { parsed_json: true, render_style: true, style_id: true },
  });
  const stills = await db().referenceStill.findMany({ where: { storyboard_id: id } });
  // The parsed board is seeded loosely; the cast is what computeFrameInputs expects.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- seeded fixture, not parser output
  const parsed = row.parsed_json as any;
  void page;
  return computeFrameInputs({
    parsed,
    shot: parsed.shots.find((s: { shot_number: number }) => s.shot_number === shotNumber),
    renderStyle: row.render_style,
    styleKey: row.style_id ?? null,
    model: 'test-model',
    refUrl: (entityId) => stills.find((s) => s.entity_id === entityId)?.selected ?? null,
  }) as unknown as object;
}
