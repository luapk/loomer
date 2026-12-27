import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { put } from '@vercel/blob';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { DEFAULT_IMAGE_MODEL } from '@/src/lib/image-models';
import { loadStyleSummary } from '@/src/lib/styles';
import { uniqueVisualLabels, conditioningLabel } from '@/src/lib/entity-labels';
import { getReferenceStills, upsertShotFrame, markPromptEdited } from '@/src/lib/frame-store';
import { debit, refund, imageCost, InsufficientCreditsError, insufficientPayload } from '@/src/lib/credits';
import type { ParsedStoryboard } from '@/src/schema/storyboard';
import { buildStoryStateLine } from '@/src/lib/shot-state';
import { buildShotPrompt, buildStyleDeclaration } from '@/src/lib/shot-prompt';
import { modelAspectRatio } from '@/src/lib/aspect-ratio';
import { computeFrameInputs, shotConditioning, attachedReferences } from '@/src/lib/frame-inputs';
import { buildScaleBlock } from '@/src/lib/scale-ledger';
import { variationIdsForPrompts } from '@/src/lib/frame-edit';
import { masterFor, usesSceneMaster } from '@/src/lib/scene-master';
import { fetchImageAsBase64, renderShotImage, type LoadedImage } from '@/src/lib/shot-render';
import { buildScreenBindingLine } from '@/src/lib/screen-binding';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ---------------------------------------------------------------------------
// Request body type
// ---------------------------------------------------------------------------

interface RegenShotBody {
  shotNumber: number;
  variations: string[];
  overridePrompt?: string;
  excludedEntityIds?: string[];
}

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const accessError = await assertStoryboardAccess(getDb(), id, auth);
  if (accessError) return accessError;


  let body: RegenShotBody;
  try {
    body = (await request.json()) as RegenShotBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { shotNumber, variations, overridePrompt, excludedEntityIds } = body;
  if (typeof shotNumber !== 'number' || !Number.isInteger(shotNumber)) {
    return NextResponse.json({ error: 'shotNumber must be an integer' }, { status: 400 });
  }
  if (!Array.isArray(variations)) {
    return NextResponse.json({ error: 'variations must be an array' }, { status: 400 });
  }

  const db = getDb();
  const storyboard = await db.storyboard.findUnique({
    where: { id },
    select: { parsed_json: true, image_model: true, render_style: true, style_ref_url: true, style_id: true, scene_master: true },
  });
  if (!storyboard) {
    return NextResponse.json({ error: 'Storyboard not found' }, { status: 404 });
  }
  if (!storyboard.parsed_json) {
    return NextResponse.json({ error: 'Storyboard not yet parsed' }, { status: 422 });
  }

  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'GOOGLE_AI_API_KEY not set' }, { status: 503 });
  }

  const parsed = storyboard.parsed_json as unknown as ParsedStoryboard;
  const model = storyboard.image_model ?? DEFAULT_IMAGE_MODEL;
  const renderStyle = storyboard.render_style;

  const shot = parsed.shots.find((s) => s.shot_number === shotNumber);
  if (!shot) {
    return NextResponse.json({ error: `Shot ${shotNumber} not found in storyboard` }, { status: 404 });
  }

  // Build entity name lookup early — needed for character-context injection below.
  const entityNames: Record<string, string> = {};
  for (const c of parsed.characters) entityNames[c.id] = c.name;
  for (const l of parsed.locations) entityNames[l.id] = l.name;
  for (const p of parsed.props) entityNames[p.id] = p.name;

  // Build IP-safe visual labels for conditioning — use reference_still_prompt excerpts
  // so known brand/franchise names (e.g. "Wolverine", "Sabretooth") never appear in
  // the conditioning label text sent to the image model.
  // Labels must be unique: they are the only thing telling the model which
  // conditioning image is which entity, and two guises of one performer share
  // their physical description verbatim by design. See src/lib/entity-labels.ts.
  const entityVisualLabels = uniqueVisualLabels([
    ...parsed.characters.map((c) => ({ id: c.id, prompt: c.reference_still_prompt })),
    ...parsed.locations.map((l) => ({ id: l.id, prompt: l.reference_still_prompt })),
    ...parsed.props.map((p) => ({ id: p.id, prompt: p.name })),
  ]);

  // Left out for this render (the request) or for good (the frame's record).
  const frameRow = await db.shotFrame.findUnique({
    where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: shotNumber } },
    select: { excluded: true },
  });
  const excluded = new Set([...(excludedEntityIds ?? []), ...(frameRow?.excluded ?? [])]);

  // Build prompt — use override text if provided, otherwise the storyboard key frame prompt.
  // Style prefix always comes first; Director's note variations are appended regardless.
  const editedPrompt = overridePrompt?.trim() ?? '';
  const keyFrameText = editedPrompt || shot.key_frame_prompt;
  // Omit the authoritative grammar line when variations are selected — a
  // cinematographic variation (POV, low angle, OTS…) deliberately departs
  // from the storyboard's grammar and must not be contradicted by it.
  const grammarForRegen = variations.length > 0 ? undefined : shot.grammar;
  let prompt = buildShotPrompt({
    keyFramePrompt: keyFrameText,
    renderStyle,
    styleLock: parsed.style_lock,
    shotNumber: shot.shot_number,
    grammar: grammarForRegen,
    storyState: buildStoryStateLine(parsed, shot, { excluded, prompt: keyFrameText }),
    scale: buildScaleBlock(parsed, shot, { excluded, prompt: keyFrameText }),
  });
  if (variations.length > 0) {
    // For OTS / dirty-single variations, inject the shot's character names so the model
    // knows which character to blur vs keep in focus.
    // Strip the appearance descriptor after the em-dash — the reference image
    // is the appearance authority and text descriptions compete with it.
    const shotCharacterNames = shot.continuity.characters
      .map((charId: string) => entityNames[charId])
      .filter((n): n is string => Boolean(n))
      .map((n) => n.split(/\s[—–]\s/)[0]?.trim() ?? n);
    const enhancedVariations = variations.map((v) => {
      if (
        shotCharacterNames.length >= 2 &&
        (v.includes('dirty single') || v.includes('Over-the-shoulder'))
      ) {
        return `${v} Characters in this shot: ${shotCharacterNames.join(', ')}. The shot description identifies who is primary (in focus) and who is the blurred foreground presence.`;
      }
      return v;
    });
    prompt += `\n\nDirector's note: ${enhancedVariations.join(' ')}`;
  }

  // Collect named conditioning refs.
  const refStills = await getReferenceStills(db, id);
  const selectedRefUrl = (entityId: string): string | null =>
    refStills[entityId]?.selected ?? null;

  // The scene's wide shot as a layout guide, when the board has that switched
  // on and this isn't the wide shot itself.
  let masterUrl: string | null = null;
  let geographyRef: LoadedImage | null = null;
  if (usesSceneMaster(renderStyle, storyboard.scene_master)) {
    const master = masterFor(parsed.shots, shotNumber);
    if (master) {
      const masterFrame = await db.shotFrame.findUnique({
        where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: master.shot_number } },
        select: { status: true, url: true },
      });
      if (masterFrame?.status === 'done' && masterFrame.url) {
        masterUrl = masterFrame.url;
        geographyRef = await fetchImageAsBase64(masterUrl);
      }
    }
  }

  // Only what this frame shows, within the model's budget for references.
  const visibleCharacterIds = shotConditioning(parsed, shot, excluded, keyFrameText).characters;
  const conditioningEntities = attachedReferences({
    parsed, shot, model, excluded, prompt: keyFrameText,
    refUrl: selectedRefUrl,
    geography: geographyRef ? masterUrl : null,
  }).map(({ id: entityId, url }) => ({
    id: entityId,
    name: entityVisualLabels[entityId] ?? entityNames[entityId] ?? entityId,
    url,
  }));
  const attachedIds = new Set(conditioningEntities.map((e) => e.id));

  // Only characters whose reference actually got attached can be bound to a
  // position — naming a reference that isn't there would point at nothing.
  const boundCharacterIds = visibleCharacterIds.filter((cid) => attachedIds.has(cid));
  const screenBinding = buildScreenBindingLine(
    boundCharacterIds,
    (cid) => conditioningLabel(entityVisualLabels[cid] ?? entityNames[cid] ?? cid),
    shot.continuity.screen_positions,
  );

  const ai = new GoogleGenAI({ apiKey });

  // Fetch the style's images once for STYLE_REF mode.
  // Capped hard: style images compete with identity references inside the same
  // prompt, and past ~2 the model starts taking content from them. The written
  // summary carries the rest of the style.
  // Deliberately empty — see generate-shots. Style travels as text in
  // STYLE_REF mode so identity references are the only images in the prompt.
  const styleRefImages: LoadedImage[] = [];
  const styleSummary = renderStyle === 'STYLE_REF'
    ? await loadStyleSummary(db, storyboard)
    : null;

  const styleDeclaration = buildStyleDeclaration(
    renderStyle,
    parsed.style_lock,
    shot.shot_number,
    shot.grammar,
    styleSummary,
  );

  // Charge for the one image, refunded below if the model doesn't deliver.
  let chargedCredits = 0;
  try {
    chargedCredits = await debit(db, auth, imageCost(model), {
      storyboardId: id,
      note: `Regenerate shot ${shotNumber}`,
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      return NextResponse.json(insufficientPayload(err), { status: 402 });
    }
    throw err;
  }
  const refundCharge = (note: string) =>
    refund(db, auth, chargedCredits, { storyboardId: id, note }).catch(() => { /* best effort */ });

  let img: { data: string; mimeType: string } | null;
  const failedRefNames = new Set<string>();
  try {
    // A reference that fails to load is dropped rather than failing the frame.
    const loaded = await Promise.all(
      conditioningEntities.map(async (e) => ({ name: e.name, img: await fetchImageAsBase64(e.url) })),
    );
    const conditioning = loaded.filter(
      (e): e is { name: string; img: LoadedImage } => e.img !== null,
    );
    for (const e of loaded) if (e.img === null) failedRefNames.add(e.name);
    img = await renderShotImage({
      ai, model, prompt, styleDeclaration, conditioning, styleRefImages, screenBinding, geographyRef,
      aspectRatio: modelAspectRatio(parsed.style_lock.aspect_ratio),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await refundCharge(`Shot ${shotNumber} regen failed`);
    return NextResponse.json({ error: `Image generation failed: ${message}` }, { status: 502 });
  }

  if (!img) {
    await refundCharge(`Shot ${shotNumber} regen returned no image`);
    return NextResponse.json({ error: 'No image returned from model' }, { status: 502 });
  }

  const buffer = Buffer.from(img.data, 'base64');
  const ext = img.mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const blobPath = `${id}/shots/${shotNumber}-regen-${Date.now()}.${ext}`;

  const blob = await put(blobPath, buffer, { access: 'public', contentType: img.mimeType });

  // Push the previous render URL into history (newest-first) and write ONLY
  // this shot's row — a concurrent board run can no longer be clobbered, and
  // this regen can no longer be overwritten by it.
  const prevRow = await db.shotFrame.findUnique({
    where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: shotNumber } },
    select: { url: true, history: true },
  });
  const prevUrl = prevRow?.url ?? null;
  const prevHistory = prevRow?.history ?? [];
  const history = prevUrl ? [prevUrl, ...prevHistory].slice(0, 10) : prevHistory;
  const attached = new Set(
    conditioningEntities.filter((e) => !failedRefNames.has(e.name)).map((e) => e.url),
  );
  const inputs = computeFrameInputs({
    parsed, shot, renderStyle, model,
    styleKey: storyboard.style_id ?? null,
    refUrl: (entityId) => {
      const url = selectedRefUrl(entityId);
      return url && attached.has(url) ? url : null;
    },
    excluded: [...excluded],
    promptOverride: keyFrameText,
    note: variations.length > 0,
    noteIds: variationIdsForPrompts(variations),
    geography: geographyRef ? masterUrl : null,
  });
  await upsertShotFrame(db, id, shotNumber, { status: 'done', url: blob.url, history, inputs });

  // An edited prompt is a change to the board, not a one-off override. Persist
  // it so reopening the prompt shows what actually produced the frame on screen
  // rather than the superseded original. Variations are deliberately NOT
  // persisted — a director's note is a transient instruction for one render.
  const promptChanged = Boolean(editedPrompt) && editedPrompt !== shot.key_frame_prompt;
  if (promptChanged) {
    await persistKeyFramePrompt(db, id, shotNumber, editedPrompt);
    // A hand-tuned prompt is the user's, not the pipeline's: the automatic
    // reference sync must not rewrite it.
    await markPromptEdited(db, id, shotNumber).catch(() => { /* best effort */ });
  }

  return NextResponse.json({
    url: blob.url,
    history,
    inputs,
    ...(promptChanged ? { keyFramePrompt: editedPrompt, promptEdited: true } : {}),
  });
}

/**
 * Writes one shot's key_frame_prompt back into parsed_json.
 *
 * parsed_json is a single Json column, so this is a read-modify-write and a
 * concurrent board run could clobber it. Re-reading inside a transaction keeps
 * the window to the transaction itself, and the shot is matched by number
 * rather than index so a reorder landing in between can't move the edit onto
 * the wrong frame.
 */
async function persistKeyFramePrompt(
  db: ReturnType<typeof getDb>,
  storyboardId: string,
  shotNumber: number,
  newPrompt: string,
): Promise<void> {
  try {
    await db.$transaction(async (tx) => {
      const row = await tx.storyboard.findUnique({
        where: { id: storyboardId },
        select: { parsed_json: true },
      });
      const current = row?.parsed_json as unknown as ParsedStoryboard | null;
      if (!current?.shots) return;
      if (!current.shots.some((s) => s.shot_number === shotNumber)) return;

      const shots = current.shots.map((s) =>
        s.shot_number === shotNumber ? { ...s, key_frame_prompt: newPrompt } : s,
      );
      await tx.storyboard.update({
        where: { id: storyboardId },
        data: { parsed_json: { ...current, shots } as unknown as object },
      });
    });
  } catch {
    // The image rendered and is already saved — failing the request over a
    // prompt write would lose the frame the user just paid for.
  }
}
