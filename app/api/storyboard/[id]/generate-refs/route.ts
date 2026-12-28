import { fetchImageAsBase64 } from '@/src/lib/shot-render';
import { PLAIN_SURFACES_REPRISE, PLAIN_SURFACES_RULE, baseNote, referenceBases } from '@/src/lib/reference-rules';
import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI, Modality } from '@google/genai';
import { put } from '@vercel/blob';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { DEFAULT_IMAGE_MODEL } from '@/src/lib/image-models';
import { loadStyleImages, loadStyleSummary } from '@/src/lib/styles';
import { partitionByVoiceOnly } from '@/src/lib/character-identity';
import { getReferenceStills, upsertReferenceStill } from '@/src/lib/frame-store';
import type { RefEntity } from '@/src/lib/reference-stills';
import type { ParsedStoryboard } from '@/src/schema/storyboard';
import { PHOTOREAL_STYLE } from '@/src/lib/photoreal-style';
import { styleKey, withMadeIn } from '@/src/lib/ref-style';
import { debit, refund, imagesCost, InsufficientCreditsError, insufficientPayload } from '@/src/lib/credits';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;

const WATERCOLOUR_STYLE =
  'Pencil sketch with simple watercolour wash. Clean hand-drawn pencil line work, loose gestural marks, flat areas of muted translucent watercolour colour, white paper showing through, minimal detail. Traditional storyboard illustration. No photorealism, no CGI, no digital art. Naturalistic human anatomy and facial proportions throughout — eyes sized as in real life, iris occupying roughly one-third of visible eye height with natural sclera visible on both sides. No enlarged irises, no anime-style or cartoon-style eye exaggeration, no chibi proportions, no Disney-inflated eyes.';


// Preamble prepended to every reference still prompt.
// Establishes the output contract before the entity description so the model
// doesn't drift into narrative storyboard mode.
const REF_PREAMBLE =
  'This is a CLEAN REFERENCE IMAGE for a single entity — a neutral-lit portrait or product shot with NO narrative context. ' +
  'Single subject only, plain or simple background, single moment, single viewpoint. ' +
  'DO NOT include: text overlays, captions, labels, scene descriptors, temporal markers ("present day", "1962"), ' +
  'split panels, before/after panels, collages, multiple time periods, or multiple scenes. ' +
  'The image must contain ONLY the entity described below and nothing else that tells a story. ' +
  PLAIN_SURFACES_RULE;

function buildPrompt(
  entity: RefEntity,
  renderStyle: string,
  styleLock: ParsedStoryboard['style_lock'],
  styleRefDescription?: string,
): string {
  const base = entity.reference_still_prompt;
  if (renderStyle === 'WATERCOLOUR_SKETCH') {
    return `${REF_PREAMBLE}\n\nStyle: ${WATERCOLOUR_STYLE}\n\n${base}\n\n${PLAIN_SURFACES_REPRISE}`;
  }
  if (renderStyle === 'STYLE_REF') {
    const styleNote = styleRefDescription
      ? `${styleRefDescription} Match this style exactly, as shown in the provided style reference image(s).`
      : 'Match the visual style of the provided style reference image(s).';
    return `${REF_PREAMBLE}\n\nStyle: ${styleNote}\n\n${base}\n\n${PLAIN_SURFACES_REPRISE}`;
  }
  return `${REF_PREAMBLE}\n\nStyle: ${PHOTOREAL_STYLE}\n\n${base}\n\n${PLAIN_SURFACES_REPRISE}`;
}


// Generate one image, retrying on 429/400 with exponential backoff (up to 3 attempts).
// Returns base64 bytes + mime type, or null if the response contains no image part.
// Returns image data, or throws a descriptive error explaining why no image was produced.
async function generateOneImage(
  ai: GoogleGenAI,
  model: string,
  prompt: string,
  // Style reference images are passed as the first conditioning parts in
  // STYLE_REF mode — a named style carries up to 4 of them.
  styleRefImages: { data: string; mimeType: string }[] = [],
  /** A picture of the entity this one has to match, with the note that introduces it. */
  sameSubject: { img: { data: string; mimeType: string }; note: string } | null = null,
): Promise<{ data: string; mimeType: string }> {
  const delays = [5000, 15000, 30000];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- GoogleGenAI Part type varies by version
  const parts: any[] = [];
  if (sameSubject) {
    parts.push({ text: sameSubject.note });
    parts.push({ inlineData: { data: sameSubject.img.data, mimeType: sameSubject.img.mimeType } });
  }
  if (styleRefImages.length > 0) {
    parts.push({ text: '[STYLE REFERENCE: The image(s) below define one visual style — match its colour palette, lighting, rendering technique, and texture exactly. Do NOT copy any subject, character, or composition from them.]' });
    for (const img of styleRefImages) parts.push({ inlineData: { data: img.data, mimeType: img.mimeType } });
  }
  parts.push({ text: prompt });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
  const contents: any = parts.length > 1 ? [{ role: 'user', parts }] : prompt;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      // IMAGE-only modality prevents Gemini from producing annotated
      // storyboard-style frames with text overlays burned into the image.
      const response = await ai.models.generateContent({
        model,
        contents,
        config: { responseModalities: [Modality.IMAGE] },
      });
      const candidate = response.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          return { data: part.inlineData.data, mimeType: part.inlineData.mimeType ?? 'image/png' };
        }
      }
      // No image returned — surface finish reason for debugging
      const finishReason = candidate?.finishReason ?? 'UNKNOWN';
      throw new Error(`No image in response (model: ${model}). Finish reason: ${finishReason}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const msgLower = msg.toLowerCase();
      // Spending cap / billing block — 429 with cap message, not retryable.
      const isSpendingCap = msgLower.includes('spending cap') || msgLower.includes('monthly') && msgLower.includes('cap');
      const is403 = msg.includes('"code":403') || msg.includes('status: 403') || msg.includes('HTTP 403');
      const mentionsBilling = msgLower.includes('billing') || msgLower.includes('payment');
      const isHardBlock = is403 || mentionsBilling || isSpendingCap;
      const is429 = msg.includes('"code":429') || msg.includes('status: 429') || msg.includes('HTTP 429');
      const isRateLimit = is429 && !isHardBlock;
      if (isRateLimit && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]!));
        continue;
      }
      if (isHardBlock) {
        const hint = isSpendingCap
          ? 'The monthly spending cap has been reached. Raise or remove it at aistudio.google.com (Billing → Manage spending).'
          : 'The image service turned this down for quota or billing reasons. Check the plan at ai.google.dev.';
        throw new Error(`${hint} Raw: ${msg}`);
      }
      throw err;
    }
  }
  // Unreachable but required for TypeScript
  throw new Error('generateOneImage: exhausted retries');
}

// Upload a single candidate image to Vercel Blob and return its public URL.
async function uploadCandidate(
  storyboardId: string,
  entityId: string,
  index: number,
  img: { data: string; mimeType: string },
  runId: number,
): Promise<string> {
  const buffer = Buffer.from(img.data, 'base64');
  const ext = img.mimeType === 'image/jpeg' ? 'jpg' : 'png';
  const blob = await put(
    `${storyboardId}/refs/${entityId}/${runId}-${index}.${ext}`,
    buffer,
    { access: 'public', allowOverwrite: true, contentType: img.mimeType },
  );
  return blob.url;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const accessError = await assertStoryboardAccess(getDb(), id, auth);
  if (accessError) return accessError;

  const force = new URL(request.url).searchParams.get('force') === 'true';

  const storyboard = await getDb().storyboard.findUnique({
    where: { id },
    select: { parsed_json: true, image_model: true, render_style: true, style_ref_url: true, style_id: true },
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

  // For STYLE_REF mode, fetch the style's images once to be injected as
  // conditioning alongside every entity prompt.
  const styleRefImages = renderStyle === 'STYLE_REF'
    ? await loadStyleImages(getDb(), storyboard)
    : [];
  // Reference stills carry no identity references to compete with, so the full
  // image set is safe here — and the written summary sharpens it further.
  const styleSummary = renderStyle === 'STYLE_REF'
    ? await loadStyleSummary(getDb(), storyboard)
    : null;

  // A narrator or "(V.O.)" credit is a voice, not a body. Giving one a
  // reference still puts an invented person into frames that should carry
  // only the voice.
  const { rendered: renderableCharacters, voiceOnly } = partitionByVoiceOnly(parsed.characters);

  const entities: RefEntity[] = [
    ...renderableCharacters.map((c) => ({
      id: c.id, name: c.name, type: 'character' as const,
      reference_still_prompt: c.reference_still_prompt, aspectRatio: '3:4' as const,
    })),
    ...parsed.locations.map((l) => ({
      id: l.id, name: l.name, type: 'location' as const,
      reference_still_prompt: l.reference_still_prompt, aspectRatio: '16:9' as const,
    })),
    ...parsed.props
      .filter((p) => p.generates_reference_still && p.reference_still_prompt)
      .map((p) => ({
        id: p.id, name: p.name, type: 'prop' as const,
        reference_still_prompt: p.reference_still_prompt!, aspectRatio: '1:1' as const,
      })),
  ];

  const encoder = new TextEncoder();
  const ai = new GoogleGenAI({ apiKey });
  const runId = Date.now();

  // On force (redo), regenerate all entities. Otherwise skip ones that already have candidates.
  const db = getDb();
  const existing = await getReferenceStills(db, id);
  const entitiesToGenerate = force
    ? entities
    : entities.filter((e) => !(existing[e.id]?.candidates.length));

  // Charge for the run up front — 2 candidates per entity. Whatever fails is
  // refunded when the run finishes, so nobody pays for a failed render.
  const CANDIDATES_PER_ENTITY = 2;
  const plannedImages = entitiesToGenerate.length * CANDIDATES_PER_ENTITY;
  let chargedCredits = 0;
  try {
    chargedCredits = await debit(db, auth, imagesCost(model, plannedImages), {
      storyboardId: id,
      note: `Stills: ${plannedImages} images`,
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      return new Response(JSON.stringify(insufficientPayload(err)), {
        status: 402, headers: { 'Content-Type': 'application/json' },
      });
    }
    throw err;
  }

  await Promise.all(entitiesToGenerate.map((entity) =>
    upsertReferenceStill(db, id, entity.id, {
      status: 'pending', candidates: [], selected: existing[entity.id]?.selected ?? null,
    }),
  ));
  await db.storyboard.update({ where: { id }, data: { status: 'REFS_PENDING' } });

  const readable = new ReadableStream({
    async start(controller) {
      // Silent send — if browser disconnects the enqueue throws; we swallow it
      // so background DB writes continue regardless of client connection state.
      const send = (obj: Record<string, unknown>) => {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* disconnected */ }
      };

      const heartbeat = setInterval(() => {
        try { controller.enqueue(encoder.encode(': heartbeat\n\n')); } catch { /* closed */ }
      }, 10000);

      // Images that actually rendered — the shortfall against `plannedImages`
      // is refunded when the run ends.
      let imagesRendered = 0;

      try {
        send({ type: 'start', total: entitiesToGenerate.length });
        for (const voice of voiceOnly) {
          send({
            type: 'ref_warning',
            entityId: voice.id,
            message: `${voice.name} is a voice-over, so there’s no still for them and they won’t appear in frames.`,
          });
        }

        // Process up to 3 entities concurrently (6 Gemini calls max in flight).
        // generateOneImage already retries on 429 with backoff, so transient
        // rate-limit pressure degrades gracefully rather than failing the run.
        const ENTITY_CONCURRENCY = 3;
        const bases = referenceBases(parsed);
        const displayNames = Object.fromEntries(entities.map((e) => [e.id, (e.name.split(/\s[—–]\s/)[0] ?? e.name).trim()]));
        // The picture to match: the approved still, else the first one made
        // in this run, else whatever the entity already had.
        const freshStill: Record<string, string> = {};
        const stillFor = (entityId: string) =>
          existing[entityId]?.selected ?? freshStill[entityId] ?? existing[entityId]?.candidates[0];
        const processEntity = async (entity: RefEntity, i: number) => {
          const entityStart = Date.now();
          send({ type: 'entity_start', entityId: entity.id, entityName: entity.name, entityType: entity.type, index: i, total: entitiesToGenerate.length });

          await upsertReferenceStill(db, id, entity.id, {
            status: 'generating', candidates: [], selected: existing[entity.id]?.selected ?? null,
          });

          try {
            const prompt = buildPrompt(entity, renderStyle, parsed.style_lock, styleSummary ?? undefined);

            // An entity that is another one in a different state, guise or
            // view is drawn from that one's picture, so the two match.
            const baseId = bases[entity.id];
            const baseUrl = baseId ? (stillFor(baseId) ?? null) : null;
            const baseImg = baseUrl ? await fetchImageAsBase64(baseUrl) : null;
            const sameSubject = baseId && baseImg
              ? { img: baseImg, note: baseNote(entity.id, baseId, displayNames[baseId] ?? baseId) }
              : null;

            // 2 candidates in parallel per entity: small enough fan-out (2 concurrent
            // calls max) that rate limiting is not a concern.
            const candidateResults = await Promise.allSettled(
              [0, 1].map(async (j): Promise<string> => {
                const img = await generateOneImage(ai, model, prompt, styleRefImages, sameSubject);
                const url = await uploadCandidate(id, entity.id, j, img, runId);
                send({ type: 'entity_candidate', entityId: entity.id, url, index: j });
                return url;
              }),
            );

            const aiCandidates = candidateResults
              .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
              .map((r) => r.value);
            imagesRendered += aiCandidates.length;

            // If the entity had a user-uploaded selected image, keep it in the
            // candidates list so it remains visible and selectable after redo.
            const prevSelected = existing[entity.id]?.selected ?? null;
            const candidates = (prevSelected && !aiCandidates.includes(prevSelected))
              ? [...aiCandidates, prevSelected]
              : aiCandidates;

            // Collect actual rejection reasons — these are the real API errors
            const rejectionMsgs = candidateResults
              .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
              .map((r) => r.reason instanceof Error ? r.reason.message.slice(0, 200) : String(r.reason));

            const status = aiCandidates.length > 0 ? 'done' : 'error';
            const errorMsg = aiCandidates.length === 0
              ? rejectionMsgs[0] ?? 'All candidates failed with unknown error.'
              : undefined;
            // Re-read this row's selected before writing: an approval may have
            // landed while candidates were generating, and must survive.
            const liveRow = await db.referenceStill.findUnique({
              where: { storyboard_id_entity_id: { storyboard_id: id, entity_id: entity.id } },
              select: { selected: true },
            });
            await upsertReferenceStill(db, id, entity.id, {
              status, candidates,
              made_in: withMadeIn(existing[entity.id]?.made_in, aiCandidates, styleKey(renderStyle, storyboard.style_id)),
              selected: liveRow?.selected ?? existing[entity.id]?.selected ?? null,
              ...(errorMsg ? { error: errorMsg } : {}),
            });

            if (aiCandidates[0]) freshStill[entity.id] = aiCandidates[0];

            if (candidates.length > 0) {
              send({ type: 'entity_done', entityId: entity.id, candidates, durationMs: Date.now() - entityStart });
            } else {
              send({ type: 'entity_error', entityId: entity.id, message: errorMsg!, durationMs: Date.now() - entityStart });
            }
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            await upsertReferenceStill(db, id, entity.id, {
              status: 'error', candidates: [], selected: existing[entity.id]?.selected ?? null, error: message,
            });
            send({ type: 'entity_error', entityId: entity.id, message, durationMs: Date.now() - entityStart });
          }
        };

        // Two passes: entities that stand alone first, then those drawn to
        // match one of them, once there is a picture to match.
        const indexOf = new Map(entitiesToGenerate.map((e, i) => [e.id, i]));
        const inThisRun = new Set(entitiesToGenerate.map((e) => e.id));
        const waits = (e: RefEntity) => { const b = bases[e.id]; return Boolean(b && inThisRun.has(b)); };
        const runPool = async (batch: RefEntity[]) => {
          let next = 0;
          await Promise.all(
            Array.from({ length: Math.min(ENTITY_CONCURRENCY, batch.length) }, async () => {
              while (next < batch.length) {
                const entity = batch[next++]!;
                await processEntity(entity, indexOf.get(entity.id)!);
              }
            }),
          );
        };
        await runPool(entitiesToGenerate.filter((e) => !waits(e)));
        await runPool(entitiesToGenerate.filter(waits));

        await db.storyboard.update({ where: { id }, data: { status: 'REFS_PENDING' } });
        send({ type: 'done', total: entitiesToGenerate.length });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        send({ type: 'error', message });
      } finally {
        clearInterval(heartbeat);
        // Refund whatever didn't render — including everything, if the run
        // threw before it started.
        if (chargedCredits > 0) {
          const unrendered = Math.max(0, plannedImages - imagesRendered);
          if (unrendered > 0) {
            await refund(db, auth, imagesCost(model, unrendered), {
              storyboardId: id,
              note: `${unrendered} reference still${unrendered === 1 ? '' : 's'} did not render`,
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
      'Connection': 'keep-alive',
    },
  });
}
