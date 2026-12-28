import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { computeFrameInputs, type FrameInputs } from '@/src/lib/frame-inputs';
import { applyCast, applySizes, grammarAfterKeeping, promptAfterKeeping, findVariation } from '@/src/lib/frame-edit';
import type { ParsedStoryboard } from '@/src/schema/storyboard';

const RequestSchema = z
  .object({
    shotNumber: z.number().int().positive(),
    /** Who and what should be in the frame from now on. */
    cast: z
      .object({
        characters: z.array(z.string().regex(/^CHAR-[A-Z0-9-]+$/)).max(30),
        props: z.array(z.string().regex(/^PROP-[A-Z0-9-]+$/)).max(60),
      })
      .optional(),
    /** Variation IDs from the frame's last render to make part of the board. */
    keep: z.array(z.string().max(40)).max(6).optional(),
    /** How much bigger or smaller to draw things in this frame. Replaces what was stored. */
    sizes: z
      .record(z.string().regex(/^(?:CHAR|LOC|PROP)-[A-Z0-9-]+$/), z.enum(['smaller', 'bigger', 'much_bigger']))
      .refine((sizes) => Object.keys(sizes).length <= 60, { message: 'Too many sizes' })
      .optional(),
  })
  .refine((body) => body.cast || body.keep?.length || body.sizes, { message: 'Nothing to change' });

/**
 * Makes an edit to a rendered frame a change to the board.
 *
 * Three edits, in any combination:
 *
 *   cast   who and what is in the frame. Characters go into the shot's
 *          continuity; props taken out are recorded on the frame. Nothing is
 *          rendered here — the frame simply becomes out of date, the same as
 *          after any other change to what it was made from.
 *
 *   sizes  how much bigger or smaller to draw a person, a thing or the
 *          place in this frame. Stored on the shot like the cast, and the
 *          frame becomes out of date in the same way.
 *
 *   keep   the variations the current picture was rendered with ("low angle",
 *          "tighter") are written into the shot's grammar and prompt. The
 *          picture already shows them, so the frame is brought up to date
 *          rather than flagged.
 *
 * Costs nothing: no model is called.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const db = getDb();
  const accessError = await assertStoryboardAccess(db, id, auth);
  if (accessError) return accessError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsedBody = RequestSchema.safeParse(body);
  if (!parsedBody.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsedBody.error.flatten() }, { status: 400 });
  }
  const { shotNumber, cast, sizes } = parsedBody.data;
  const keep = (parsedBody.data.keep ?? []).filter((variationId) => findVariation(variationId) !== null);


  // parsed_json is one column, so this is a read-modify-write. Doing it inside
  // a transaction, matched by shot number, keeps a concurrent reorder or
  // prompt edit from being overwritten or landing on the wrong frame.
  const result = await db.$transaction(async (tx) => {
    const row = await tx.storyboard.findUnique({
      where: { id },
      select: { parsed_json: true, render_style: true, image_model: true, style_id: true },
    });
    const board = row?.parsed_json as unknown as ParsedStoryboard | null;
    const shot = board?.shots?.find((s) => s.shot_number === shotNumber);
    if (!row || !board || !shot) return null;

    const frame = await tx.shotFrame.findUnique({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: shotNumber } },
      select: { excluded: true, inputs: true, status: true },
    });

    let next = shot;
    let excluded = frame?.excluded ?? [];
    let changes: string[] = [];

    if (cast) {
      const applied = applyCast(board, shot, cast);
      next = { ...next, continuity: applied.continuity };
      // Exclusions that aren't props (set some other way) are left alone.
      excluded = [...excluded.filter((entityId) => !entityId.startsWith('PROP-')), ...applied.excluded];
    }

    if (sizes) {
      next = { ...next, continuity: applySizes(board, next, sizes) };
    }

    if (keep.length > 0) {
      const kept = grammarAfterKeeping(next.grammar, keep);
      changes = kept.changes;
      next = {
        ...next,
        grammar: kept.grammar,
        key_frame_prompt: promptAfterKeeping(next.key_frame_prompt, keep),
      };
    }

    const shots = board.shots.map((s) => (s.shot_number === shotNumber ? next : s));
    const nextBoard = { ...board, shots };
    await tx.storyboard.update({
      where: { id },
      data: { parsed_json: nextBoard as unknown as Prisma.InputJsonValue },
    });

    // Keeping a variation means the picture and the board now agree, so the
    // frame's record is rewritten to say so. A cast or size change is the opposite:
    // the record is left as it was, and the mismatch is what flags the frame.
    let inputs = (frame?.inputs ?? null) as FrameInputs | null;
    const brought = keep.length > 0 && !cast && !sizes && frame?.status === 'done' && inputs !== null;
    if (brought && inputs) {
      const stored = inputs;
      inputs = computeFrameInputs({
        parsed: nextBoard,
        shot: next,
        renderStyle: row.render_style,
        styleKey: row.style_id ?? null,
        model: stored.model,
        excluded,
        // What was attached is a fact about the render; keep it as recorded.
        refUrl: (entityId) => stored.refs[entityId] ?? null,
      });
    }

    await tx.shotFrame.upsert({
      where: { storyboard_id_shot_number: { storyboard_id: id, shot_number: shotNumber } },
      create: {
        storyboard_id: id, shot_number: shotNumber, excluded,
        ...(keep.length > 0 ? { prompt_edited: true } : {}),
      },
      update: {
        excluded,
        // A kept variation is the user's choice of words in the prompt; the
        // automatic reference sync must not rewrite it away.
        ...(keep.length > 0 ? { prompt_edited: true } : {}),
        ...(brought && inputs ? { inputs: inputs as unknown as Prisma.InputJsonValue } : {}),
      },
    });

    return { shot: next, excluded, inputs, changes, promptEdited: keep.length > 0 };
  });

  if (!result) {
    return NextResponse.json({ error: `Shot ${shotNumber} not found` }, { status: 404 });
  }
  return NextResponse.json(result);
}
