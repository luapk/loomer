import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { put } from '@vercel/blob';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { DEFAULT_IMAGE_MODEL } from '@/src/lib/image-models';
import { loadStyleSummary } from '@/src/lib/styles';
import { uniqueVisualLabels, conditioningLabel } from '@/src/lib/entity-labels';
import { getReferenceStills, getShotFrames, upsertShotFrame } from '@/src/lib/frame-store';
import { debit, refund, imagesCost, InsufficientCreditsError, insufficientPayload } from '@/src/lib/credits';
import type { ParsedStoryboard } from '@/src/schema/storyboard';
import { buildStoryStateLine } from '@/src/lib/shot-state';
import { buildShotPrompt, buildStyleDeclaration } from '@/src/lib/shot-prompt';
import { modelAspectRatio } from '@/src/lib/aspect-ratio';
import { computeFrameInputs, shotConditioning, attachedReferences } from '@/src/lib/frame-inputs';
import { buildScaleBlock } from '@/src/lib/scale-ledger';
import { fetchImageAsBase64, renderShotImage, type LoadedImage } from '@/src/lib/shot-render';
import { buildScreenBindingLine } from '@/src/lib/screen-binding';
import { pickSceneMaster, renderOrder, usesSceneMaster } from '@/src/lib/scene-master';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// Re-exported for older imports — the canonical definition lives in frame-store.
export type { ShotKeyFrames } from '@/src/lib/frame-store';
import type { ShotKeyFrames } from '@/src/lib/frame-store';

// ---------------------------------------------------------------------------
// Scene grouping — consecutive shots sharing the same location_id form a scene.
// Shots in different scenes (different location, temporal cut, flashback) run
// fully in parallel with no prevFrame passed between them.
// ---------------------------------------------------------------------------

function groupByScene(
  shots: ParsedStoryboard['shots'],
): ParsedStoryboard['shots'][] {
  const scenes: ParsedStoryboard['shots'][] = [];
  let current: ParsedStoryboard['shots'] = [];
  for (const shot of shots) {
    if (
      current.length === 0 ||
      current[current.length - 1]!.continuity.location_id === shot.continuity.location_id
    ) {
      current.push(shot);
    } else {
      scenes.push(current);
      current = [shot];
    }
  }
  if (current.length > 0) scenes.push(current);
  return scenes;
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


  const db = getDb();
  const storyboard = await db.storyboard.findUnique({
    where: { id },
    select: { parsed_json: true, image_model: true, render_style: true, style_ref_url: true, style_id: true, scene_master: true },
  });
  if (!storyboard) {
    return new Response(JSON.stringify({ error: 'Storyboard not found' }), { status: 404 });
  }
  if (!storyboard.parsed_json) {
    return new Response(JSON.stringify({ error: 'Storyboard not yet parsed' }), { status: 422 });
  }

  const apiKey = process.env.GOOGLE_AI_API_KEY;
  if (!apiKey) {
    return new Response(JSON.stringify({ error: 'GOOGLE_AI_API_KEY not set' }), { status: 503 });
  }

  const parsed = storyboard.parsed_json as unknown as ParsedStoryboard;
  const model = storyboard.image_model ?? DEFAULT_IMAGE_MODEL;
  const renderStyle = storyboard.render_style;
  const useMaster = usesSceneMaster(renderStyle, storyboard.scene_master);

  const refStills = await getReferenceStills(db, id);
  const selectedRefUrl = (entityId: string): string | null =>
    refStills[entityId]?.selected ?? null;

  // Fetch the style's images once for STYLE_REF mode.
  // Capped hard: style images compete with identity references inside the same
  // prompt, and past ~2 the model starts taking content from them. The written
  // summary carries the rest of the style.
  // Deliberately empty. Style images alongside identity references wrecked
  // character continuity even capped at two — the model kept sourcing content
  // from them. In STYLE_REF mode the style now travels as text only (the
  // written summary), and the only images in a shot prompt are identity
  // references. Reference stills still use the images: nothing competes there,
  // and they carry the look into every character before shots are rendered.
  const styleRefImages: LoadedImage[] = [];
  const styleSummary = renderStyle === 'STYLE_REF'
    ? await loadStyleSummary(db, storyboard)
    : null;

  // Build entity name lookup for labelled conditioning
  const entityNames: Record<string, string> = {};
  for (const c of parsed.characters) entityNames[c.id] = c.name;
  for (const l of parsed.locations) entityNames[l.id] = l.name;
  for (const p of parsed.props) entityNames[p.id] = p.name;

  // IP-safe visual labels — use reference_still_prompt excerpts so known brand /
  // franchise names (e.g. "Wolverine", "Sabretooth") never appear in the label
  // text sent to the image model.
  // Labels must be unique: they are the only thing telling the model which
  // conditioning image is which entity, and two guises of one performer share
  // their physical description verbatim by design. See src/lib/entity-labels.ts.
  const entityVisualLabels = uniqueVisualLabels([
    ...parsed.characters.map((c) => ({ id: c.id, prompt: c.reference_still_prompt })),
    ...parsed.locations.map((l) => ({ id: l.id, prompt: l.reference_still_prompt })),
    ...parsed.props.map((p) => ({ id: p.id, prompt: p.name })),
  ]);

  const encoder = new TextEncoder();
  const ai = new GoogleGenAI({ apiKey });
  const runId = Date.now();

  // Initialise shot state — preserve any 'done' frames from a previous run
  // so re-triggering generate-boards is incremental, not destructive. Only
  // shots that haven't completed yet are reset to 'pending' (one row each).
  const existingFrames = await getShotFrames(db, id);
  const shotKeyFrames: ShotKeyFrames = {};
  // What the user took out of each frame. Read once: the per-shot state
  // objects below are rebuilt as the run goes and would lose it.
  const excludedByShot: Record<string, string[]> = {};
  for (const [key, frame] of Object.entries(existingFrames)) {
    if (frame.excluded?.length) excludedByShot[key] = frame.excluded;
  }
  const resetWrites: Promise<void>[] = [];
  // ?shots=3,7 re-renders those frames even though they are done — used to
  // bring out-of-date frames back in line. Their current render moves into
  // history rather than being lost.
  const forced = new Set(
    (request.nextUrl.searchParams.get('shots') ?? '')
      .split(',')
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0),
  );
  for (const shot of parsed.shots) {
    const key = String(shot.shot_number);
    const prev = existingFrames[key];
    if (prev?.status === 'done' && !forced.has(shot.shot_number)) {
      shotKeyFrames[key] = prev; // keep existing render + history
    } else {
      const history = prev?.url
        ? [prev.url, ...(prev.history ?? [])].slice(0, 10)
        : (prev?.history ?? []);
      shotKeyFrames[key] = { status: 'pending', url: null, history };
      resetWrites.push(upsertShotFrame(db, id, shot.shot_number, shotKeyFrames[key]!));
    }
  }
  await Promise.all(resetWrites);

  // Only shots that still need rendering are charged for — an incremental
  // re-run doesn't re-bill frames that are already done.
  const plannedShots = parsed.shots.filter(
    (shot) => shotKeyFrames[String(shot.shot_number)]?.status !== 'done',
  ).length;
  let chargedCredits = 0;
  try {
    chargedCredits = await debit(db, auth, imagesCost(model, plannedShots), {
      storyboardId: id,
      note: `Frames: ${plannedShots} shots`,
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      return new Response(JSON.stringify(insufficientPayload(err)), {
        status: 402, headers: { 'Content-Type': 'application/json' },
      });
    }
    throw err;
  }

  await db.storyboard.update({ where: { id }, data: { status: 'SHOTS_GENERATING' } });

  const readable = new ReadableStream({
    async start(controller) {
      // Frames that actually rendered; the shortfall is refunded at the end.
      let framesRendered = 0;
      const send = (obj: Record<string, unknown>) => {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* disconnected */ }
      };

      const heartbeat = setInterval(() => {
        try { controller.enqueue(encoder.encode(': heartbeat\n\n')); } catch { /* closed */ }
      }, 10000);

      try {
        send({ type: 'start', total: parsed.shots.length });

        // Prefetch every selected reference image ONCE for the whole run.
        // Previously each shot re-fetched all of its conditioning images
        // (~entities × shots redundant fetches), and a failed fetch silently
        // dropped the entity's identity reference with no warning.
        const imageCache = new Map<string, { data: string; mimeType: string } | null>();
        const allRefUrls = new Set<string>();
        for (const entityId of Object.keys(entityNames)) {
          const url = selectedRefUrl(entityId);
          if (url) allRefUrls.add(url);
        }
        await Promise.all(
          [...allRefUrls].map(async (url) => {
            imageCache.set(url, await fetchImageAsBase64(url));
          }),
        );
        for (const entityId of Object.keys(entityNames)) {
          const url = selectedRefUrl(entityId);
          if (url && imageCache.get(url) === null) {
            send({
              type: 'ref_warning',
              entityId,
              message: `The still for ${entityNames[entityId]} wouldn’t load, so frames will render without it.`,
            });
          }
        }
        const cachedImage = (entityId: string): { data: string; mimeType: string } | null => {
          const url = selectedRefUrl(entityId);
          return url ? (imageCache.get(url) ?? null) : null;
        };

        // Scenes run concurrently (bounded); shots within a scene run
        // sequentially so each shot can receive the previous rendered frame for
        // spatial continuity. A scene boundary (different location_id)
        // guarantees prevFrame is never passed across a location cut, temporal
        // flashback, or period jump.
        //
        // Concurrency is capped: each in-flight Gemini call serializes its own
        // copy of every attached base64 reference, so unbounded Promise.all
        // over scenes (near one-per-shot on location-alternating boards) held
        // hundreds of MB and got the function killed by Vercel on large boards.
        const scenes = groupByScene(parsed.shots);
        const SCENE_CONCURRENCY = 3;
        const sceneQueue = [...scenes];

        const runScene = async (scene: ParsedStoryboard['shots']) => {
            let prevShotUrl: string | null = null;

            // With the scene-master option on, the scene's widest shot goes
            // first and its frame is given to the others as a layout guide.
            const master = useMaster ? pickSceneMaster(scene) : null;
            let masterUrl: string | null = null;
            let masterImage: LoadedImage | null = null;

            for (const shot of useMaster ? renderOrder(scene) : scene) {
              const shotKey = String(shot.shot_number);
              const isMaster = master?.shot_number === shot.shot_number;

              // Skip shots that completed in a previous run.
              if (shotKeyFrames[shotKey]?.status === 'done') {
                prevShotUrl = shotKeyFrames[shotKey]?.url ?? null;
                if (isMaster) masterUrl = prevShotUrl;
                send({
                  type: 'shot_done', shotNumber: shot.shot_number, url: shotKeyFrames[shotKey]?.url ?? '', durationMs: 0, skipped: true,
                  history: shotKeyFrames[shotKey]?.history ?? [], inputs: shotKeyFrames[shotKey]?.inputs ?? null,
                });
                continue;
              }

              const shotStart = Date.now();

              send({ type: 'shot_start', shotNumber: shot.shot_number, descriptor: shot.descriptor });

              // In-memory only — the client learns via the shot_start SSE event.
              // Not persisting 'generating' halves the DB writes per run, and a
              // killed function leaves the shot as 'pending' in the DB, which
              // the incremental re-run picks up cleanly.
              const priorHistory = shotKeyFrames[shotKey]?.history ?? [];
              shotKeyFrames[shotKey] = { status: 'generating', url: null, history: priorHistory };

              try {
                // Entities the user took out of this frame stay out on a board run.
                const leftOut = excludedByShot[shotKey] ?? [];
                const prompt = buildShotPrompt({
                  keyFramePrompt: shot.key_frame_prompt,
                  renderStyle,
                  styleLock: parsed.style_lock,
                  shotNumber: shot.shot_number,
                  grammar: shot.grammar,
                  storyState: buildStoryStateLine(parsed, shot, { excluded: leftOut }),
                  scale: buildScaleBlock(parsed, shot, { excluded: leftOut }),
                });
                const styleDeclaration = buildStyleDeclaration(
                  renderStyle,
                  parsed.style_lock,
                  shot.shot_number,
                  shot.grammar,
                  styleSummary,
                );

                // A master that failed to render or load leaves the rest of
                // the scene rendered as it always was.
                if (master && !isMaster && masterUrl && !masterImage) {
                  masterImage = await fetchImageAsBase64(masterUrl);
                }
                const geographyRef = master && !isMaster ? masterImage : null;

                // Only who and what this frame shows, within the model's budget
                // for references. A still that failed to load takes no slot.
                const visibleCharacterIds = shotConditioning(parsed, shot, leftOut).characters;
                const conditioningEntities = attachedReferences({
                  parsed, shot, model, excluded: leftOut,
                  refUrl: (entityId) => (cachedImage(entityId) ? selectedRefUrl(entityId) : null),
                  geography: geographyRef ? masterUrl : null,
                }).map(({ id: entityId }) => ({
                  id: entityId,
                  name: entityVisualLabels[entityId] ?? entityNames[entityId] ?? entityId,
                  img: cachedImage(entityId)!,
                }));
                const attachedIds = new Set(conditioningEntities.map((e) => e.id));

                // Only characters whose reference actually got attached can be
                // bound to a position — naming a reference that isn't there
                // would point the model at nothing.
                const boundCharacterIds = visibleCharacterIds.filter((cid) => attachedIds.has(cid));
                const screenBinding = buildScreenBindingLine(
                  boundCharacterIds,
                  (cid) => conditioningLabel(entityVisualLabels[cid] ?? entityNames[cid] ?? cid),
                  shot.continuity.screen_positions,
                );

                // prevFrame spatial continuity is only safe in watercolour mode —
                // in photoreal mode Gemini composites the image content rather than
                // reading it as a spatial reference.
                const prevFrame = renderStyle === 'WATERCOLOUR_SKETCH' && prevShotUrl
                  ? await fetchImageAsBase64(prevShotUrl)
                  : null;
                const img = await renderShotImage({
                  ai, model, prompt, styleDeclaration,
                  conditioning: conditioningEntities,
                  prevFrame, geographyRef, styleRefImages, screenBinding,
                  aspectRatio: modelAspectRatio(parsed.style_lock.aspect_ratio),
                });

                if (!img) {
                  const durationMs = Date.now() - shotStart;
                  shotKeyFrames[shotKey] = { status: 'error', url: null, error: 'No image returned from model', history: priorHistory };
                  await upsertShotFrame(db, id, shot.shot_number, shotKeyFrames[shotKey]!);
                  send({ type: 'shot_error', shotNumber: shot.shot_number, message: 'No image returned from model', durationMs });
                  prevShotUrl = null;
                  continue;
                }

                const buffer = Buffer.from(img.data, 'base64');
                const ext = img.mimeType === 'image/jpeg' ? 'jpg' : 'png';
                const blob = await put(
                  `${id}/shots/${shot.shot_number}-${runId}.${ext}`,
                  buffer,
                  { access: 'public', contentType: img.mimeType },
                );

                const durationMs = Date.now() - shotStart;
                // Preserve any previous render URL in the history stack (newest-first).
                const prev = shotKeyFrames[shotKey];
                const prevUrl = prev?.url;
                const prevHistory = prev?.history ?? [];
                const history = prevUrl ? [prevUrl, ...prevHistory].slice(0, 10) : prevHistory;
                // Record what this render was made from, so the board can tell
                // when it has fallen behind. Only references that actually
                // loaded count as attached.
                const inputs = computeFrameInputs({
                  parsed, shot, renderStyle, model,
                  styleKey: storyboard.style_id ?? null,
                  refUrl: (entityId) => (cachedImage(entityId) ? selectedRefUrl(entityId) : null),
                  excluded: leftOut,
                  geography: geographyRef ? masterUrl : null,
                });
                shotKeyFrames[shotKey] = { status: 'done', url: blob.url, history, inputs };
                framesRendered += 1;
                await upsertShotFrame(db, id, shot.shot_number, shotKeyFrames[shotKey]!);

                send({ type: 'shot_done', shotNumber: shot.shot_number, url: blob.url, durationMs, history, inputs });
                prevShotUrl = blob.url;
                if (isMaster) masterUrl = blob.url;
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                const durationMs = Date.now() - shotStart;
                shotKeyFrames[shotKey] = { status: 'error', url: null, error: message, history: priorHistory };
                await upsertShotFrame(db, id, shot.shot_number, shotKeyFrames[shotKey]!);
                send({ type: 'shot_error', shotNumber: shot.shot_number, message, durationMs });
                prevShotUrl = null;
              }
            }
        };

        await Promise.all(
          Array.from({ length: Math.min(SCENE_CONCURRENCY, sceneQueue.length) }, async () => {
            for (;;) {
              const scene = sceneQueue.shift();
              if (!scene) return;
              await runScene(scene);
            }
          }),
        );

        await db.storyboard.update({
          where: { id },
          data: { status: 'COMPLETE' },
        });
        send({ type: 'done', total: parsed.shots.length });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        send({ type: 'error', message });
      } finally {
        clearInterval(heartbeat);
        if (chargedCredits > 0) {
          const unrendered = Math.max(0, plannedShots - framesRendered);
          if (unrendered > 0) {
            await refund(db, auth, imagesCost(model, unrendered), {
              storyboardId: id,
              note: `${unrendered} key frame${unrendered === 1 ? '' : 's'} did not render`,
            }).catch(() => { /* never fail the stream over a refund */ });
          }
        }
        controller.close();
      }
    },
  });

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
