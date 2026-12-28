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
    continuity: {
      ...first.continuity, characters: ['CHAR-MAN'], location_id: 'LOC-GYM',
      // Shot 2 shows the brush; the other two do not.
      props_persisting: [], props_introduced: n === 2 ? ['PROP-BRUSH'] : [],
    },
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
  // The board is still settling when it first paints (fonts, the cut check's
  // summary arriving above the cards), so a forced click can land where the
  // button was a moment ago. Click until the editor is actually open.
  await expect(async () => {
    await page.getByTestId(`edit-frame-${shot}`).click({ force: true });
    await expect(page.getByTestId('frame-editor')).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
}

const shotOf = async (id: string, n: number) => {
  const row = await db().storyboard.findUniqueOrThrow({ where: { id }, select: { parsed_json: true } });
  const shots = (row.parsed_json as { shots: { shot_number: number; grammar: { scale: string; angle: string }; key_frame_prompt: string; continuity: { characters: string[]; props_in_frame?: string[] | null } }[] }).shots;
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
    // A prop is in the cast of the frame that shows it.
    await expect(page.getByTestId('cast-PROP-BRUSH')).toHaveAttribute('data-on', 'true');
    // No approved still means nothing to attach, and the menu says so.
    await expect(page.getByTestId('cast-CHAR-NOSTILL')).toBeDisabled();
    // A voice-over is never in frame, so it is not offered.
    await expect(page.getByTestId('cast-CHAR-VO')).toHaveCount(0);

    await page.getByTestId('cast-CHAR-HEADBAND').click();
    await expect(page.getByTestId('frame-render')).toHaveText(/Save and re-render/);
  });

  test('shows the prompt, and says when a change of cast leaves the words behind', async ({ page }) => {
    const email = uniqueEmail('words');
    await signUp(page, email);
    const id = await seedBoard(email);
    await openEditor(page, id, 2);

    // The prompt is on show without opening anything, and nothing nags yet.
    const prompt = page.getByTestId('frame-prompt');
    await expect(prompt).toHaveValue('The man lifts, beat 2.');
    await expect(page.getByTestId('prompt-gap')).toHaveCount(0);

    // Someone added whom the words never mention.
    await page.getByTestId('cast-CHAR-HEADBAND').click();
    await expect(page.getByTestId('prompt-gap')).toContainText('doesn’t mention Headband Man');
    // The words are the user's: adding to the cast did not rewrite them.
    await expect(prompt).toHaveValue('The man lifts, beat 2.');
    await prompt.fill('The man lifts, beat 2. Headband Man spots him.');
    await expect(page.getByTestId('prompt-gap')).toHaveCount(0);

    // Someone taken out whom the words still name.
    await page.getByTestId('cast-CHAR-MAN').click();
    await expect(page.getByTestId('prompt-gap')).toContainText('still mentions The Man');

    await page.getByTestId('prompt-reset').click();
    await expect(prompt).toHaveValue('The man lifts, beat 2.');
  });

  test('alternatives swap, and the sections count what is chosen', async ({ page }) => {
    const email = uniqueEmail('direct');
    await signUp(page, email);
    const id = await seedBoard(email);
    await openEditor(page, id, 2);

    const pressed = (vid: string) => page.getByTestId(`variation-${vid}`);
    await pressed('low').click();
    await expect(pressed('low')).toHaveAttribute('aria-pressed', 'true');
    // A second camera height replaces the first: a frame has one.
    await pressed('high').click();
    await expect(pressed('low')).toHaveAttribute('aria-pressed', 'false');
    await expect(pressed('high')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('direct-camera')).toContainText('1');

    // Lighting choices combine, up to the limit of five in all.
    await page.getByTestId('direct-light').click();
    for (const vid of ['noir', 'backlit', 'window', 'side_light']) await pressed(vid).click();
    await expect(page.getByTestId('direct-light')).toContainText('4');
    await expect(pressed('practical')).toBeDisabled();
    // At the limit, an alternative can still be swapped for another.
    await page.getByTestId('direct-camera').click();
    await expect(pressed('overhead')).toBeEnabled();
    await expect(pressed('closeup')).toBeDisabled();

    // The classic options are all reachable.
    await page.getByTestId('direct-performance').click();
    for (const vid of ['neutral', 'disgust', 'sadness', 'to_camera']) await expect(pressed(vid)).toBeVisible();
    await page.getByTestId('direct-frame').click();
    for (const vid of ['thirds', 'negative_space', 'shallow']) await expect(pressed(vid)).toBeVisible();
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
    await expect(page.getByTestId('stale-badge')).toHaveCount(0);

    const res = await page.request.post(`/api/storyboard/${id}/frame-edit`, {
      data: { shotNumber: 2, cast: { characters: ['CHAR-MAN', 'CHAR-HEADBAND'], props: [] } },
    });
    expect(res.status()).toBe(200);

    expect((await shotOf(id, 2)).continuity.characters).toEqual(['CHAR-MAN', 'CHAR-HEADBAND']);
    const frame = await db().shotFrame.findUniqueOrThrow({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: 2 } },
    });
    // Taking a prop out is a fact about the shot, not a list kept beside it.
    expect((await shotOf(id, 2)).continuity.props_in_frame).toEqual([]);
    expect(frame.excluded).toEqual([]);
    // Nothing was rendered, so the picture is untouched…
    expect(frame.url).toContain('Shot%202');

    // …and the board says it no longer matches.
    await page.reload();
    await expect(page.getByTestId('stale-badge')).toHaveCount(1);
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
    await expect(page.getByTestId('unkept-note')).toContainText('One size tighter');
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
    await expect(page.getByTestId('stale-badge')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('stale-badge')).toHaveCount(0);
    await expect(page.getByTestId('card-cut-note')).toHaveCount(2);
  });

  test('a thing that came out the wrong size can be nudged, and the nudge sticks', async ({ page }) => {
    const email = uniqueEmail('size');
    await signUp(page, email);
    const id = await seedBoard(email);
    await openEditor(page, id, 2);

    // What the frame shows can be sized; what it does not show is not offered.
    const sizes = page.getByTestId('frame-sizes');
    await expect(sizes).toContainText('Gym');
    await expect(sizes).toContainText('The Man');
    await expect(sizes).toContainText('Toothbrush');
    await expect(sizes).not.toContainText('Headband Man');
    await expect(page.getByTestId('size-PROP-BRUSH-as-written')).toHaveAttribute('aria-checked', 'true');

    await page.getByTestId('size-PROP-BRUSH-much_bigger').click();
    await page.getByTestId('size-CHAR-MAN-smaller').click();
    await expect(page.getByTestId('size-PROP-BRUSH-much_bigger')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('frame-render')).toHaveText(/Save and re-render/);
    await expect(page.getByTestId('frame-editor')).toContainText('size change');

    // Taking the brush out of the frame takes its nudge with it.
    await page.getByTestId('cast-PROP-BRUSH').click();
    await expect(sizes).not.toContainText('Toothbrush');
    await page.getByTestId('cast-PROP-BRUSH').click();
    await expect(page.getByTestId('size-PROP-BRUSH-much_bigger')).toHaveAttribute('aria-checked', 'true');

    // No image model here: the render is stubbed, the save is real.
    await page.route(`**/api/storyboard/${id}/regen-shot`, (route) =>
      route.fulfill({ json: { url: swatch('#7c2d12', 'Shot 2 again') } }));
    await page.getByTestId('frame-render').click();
    await expect(page.getByTestId('frame-editor')).toHaveCount(0);

    const stored = (await shotOf(id, 2)).continuity as unknown as { size_in_frame: { entity_id: string; size: string }[] };
    expect(stored.size_in_frame).toEqual([
      { entity_id: 'CHAR-MAN', size: 'smaller' },
      { entity_id: 'PROP-BRUSH', size: 'much_bigger' },
    ]);

    // Open it again: the editor starts from what the board holds.
    await openEditor(page, id, 2);
    await expect(page.getByTestId('size-CHAR-MAN-smaller')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('size-CHAR-MAN-as-written').click();
    await page.getByTestId('size-PROP-BRUSH-as-written').click();
    await page.getByTestId('frame-render').click();
    await expect(page.getByTestId('frame-editor')).toHaveCount(0);
    expect(((await shotOf(id, 2)).continuity as unknown as { size_in_frame: unknown }).size_in_frame).toBeNull();
  });

  test('a size for something that is not an entity is refused', async ({ page }) => {
    const email = uniqueEmail('sizebad');
    await signUp(page, email);
    const id = await seedBoard(email);
    const bad = await page.request.post(`/api/storyboard/${id}/frame-edit`, {
      data: { shotNumber: 2, sizes: { 'the brush': 'bigger' } },
    });
    expect(bad.status()).toBe(400);
    const wrong = await page.request.post(`/api/storyboard/${id}/frame-edit`, {
      data: { shotNumber: 2, sizes: { 'PROP-BRUSH': 'gigantic' } },
    });
    expect(wrong.status()).toBe(400);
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

test.describe('rendering the board again', () => {
  test.setTimeout(90_000);

  /** Catches the render request so no image model is called, and reports what was asked for. */
  async function asked(page: Page, id: string) {
    const seen: { url: string | null } = { url: null };
    await page.route(`**/api/storyboard/${id}/generate-shots**`, async (route) => {
      seen.url = route.request().url();
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"stopped by the test"}' });
    });
    return seen;
  }

  test('a finished board renders every frame again, not none of them', async ({ page }) => {
    const email = uniqueEmail('rerender');
    await signUp(page, email);
    const id = await seedBoard(email);
    const seen = await asked(page, id);

    await page.goto(`/storyboard/${id}`);
    // A finished board keeps redoing it out of the way until asked.
    await expect(page.getByTestId('render-board')).toHaveCount(0);
    await page.getByTestId('look-toggle').click();
    const button = page.getByTestId('render-board');
    await expect(button).toHaveText(/Re-render the board/);
    await button.click();
    await expect.poll(() => seen.url).toContain('shots=1,2,3');
  });

  test('a part-finished board renders only what is missing', async ({ page }) => {
    const email = uniqueEmail('rest');
    await signUp(page, email);
    const id = await seedBoard(email);
    await db().shotFrame.delete({ where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: 3 } } });
    const seen = await asked(page, id);

    await page.goto(`/storyboard/${id}`);
    const button = page.getByTestId('render-board');
    await expect(button).toHaveText(/Render the rest/);
    await button.click();
    await expect.poll(() => seen.url).not.toBeNull();
    expect(seen.url).not.toContain('shots=');
  });
});

test.describe('the look and model panel', () => {
  test.setTimeout(90_000);

  test('folds to one line once the board has frames, and opens when asked', async ({ page }) => {
    const email = uniqueEmail('fold');
    await signUp(page, email);
    const id = await seedBoard(email);
    await page.goto(`/storyboard/${id}`);

    const panel = page.getByTestId('look-panel');
    await expect(panel).toHaveAttribute('data-open', 'false');
    // Folded, it still says what the board was made with.
    await expect(page.getByTestId('look-summary')).toContainText('Photoreal');
    await expect(page.getByTestId('look-summary')).toContainText('Nano Banana');
    await expect(page.getByTestId('image-model')).toHaveCount(0);
    await expect(panel).not.toContainText('Redo stills');

    await page.getByTestId('look-toggle').click();
    await expect(panel).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('image-model')).toBeVisible();
    await expect(panel).toContainText('Redo stills');
    await expect(panel).toContainText('Watercolour sketch');

    // It stays as the user left it when they move between tabs.
    await page.getByRole('tab', { name: /Elements/ }).click();
    await expect(page.getByTestId('look-panel')).toHaveAttribute('data-open', 'true');

    await page.getByTestId('look-toggle').click();
    await expect(page.getByTestId('look-panel')).toHaveAttribute('data-open', 'false');
  });

  test('stays open, with nothing to fold, before any frame is rendered', async ({ page }) => {
    const email = uniqueEmail('nofold');
    await signUp(page, email);
    const id = await seedBoard(email);
    await db().shotFrame.deleteMany({ where: { storyboard_id: id } });
    await page.goto(`/storyboard/${id}`);
    await page.getByRole('tab', { name: /Elements/ }).click();

    await expect(page.getByTestId('look-panel')).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('image-model')).toBeVisible();
    await expect(page.getByTestId('look-toggle')).toHaveCount(0);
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
