import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;

/** How long a 'writing' marker is believed without being refreshed. */
const IN_PROGRESS_WINDOW_MS = 45_000;

import { z } from 'zod';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { getAnthropicClient } from '@/src/lib/anthropic';
import { loadSkill } from '@/src/lib/skill-prompt';
import { streamSkill, logWritingUsage } from '@/src/lib/skill-stream';
import {
  buildShotsRequest,
  extractShotBlocks,
  parseShotTable,
  readGroupOutput,
  splitPlan,
} from '@/src/lib/writing-plan';
import { debit, refund, insufficientPayload, InsufficientCreditsError } from '@/src/lib/credits';
import { shotsWritingCost } from '@/src/lib/board-cost';

const RequestSchema = z.object({
  /** Which shot group to write. */
  index: z.number().int().min(0),
  /** Write the group again even if it is already complete. */
  force: z.boolean().optional(),
});

/**
 * Pass 2: writes one group of shot blocks against the board's plan.
 *
 * The client runs several of these at once. Each is its own function
 * invocation with its own 800 seconds and writes at most a handful of shots,
 * so the time a board takes is roughly its slowest group, not the sum.
 *
 * A group keeps whatever complete blocks it already has. A retry asks only for
 * the shots still missing, so a response that was cut off costs the tail, not
 * the group.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const accessError = await assertStoryboardAccess(getDb(), id, auth);
  if (accessError) return accessError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
  }
  const { index, force } = parsed.data;

  const db = getDb();
  const [storyboard, group] = await Promise.all([
    db.storyboard.findUnique({
      where: { id },
      select: { source_input: true, writing_plan: true },
    }),
    db.writingGroup.findUnique({ where: { storyboard_id_index: { storyboard_id: id, index } } }),
  ]);
  if (!storyboard?.writing_plan || !group) {
    return NextResponse.json(
      { error: 'This storyboard has no shot group with that index', code: 'NO_SUCH_GROUP' },
      { status: 404 },
    );
  }

  const shots = parseShotTable(storyboard.writing_plan);
  if (!shots) {
    return NextResponse.json(
      { error: 'The plan no longer has a readable shot list', code: 'PLAN_UNREADABLE' },
      { status: 422 },
    );
  }

  // Another request is already writing this group — the same board in a
  // second tab, or this tab before a reload. Its result will be in the row
  // shortly; writing it twice would only pay for it twice. The marker goes
  // stale after IN_PROGRESS_WINDOW_MS so a request that died can't hold a
  // group forever.
  if (
    !force &&
    group.status === 'writing' &&
    Date.now() - group.updated_at.getTime() < IN_PROGRESS_WINDOW_MS
  ) {
    return NextResponse.json(
      { error: 'This group is already being written', code: 'IN_PROGRESS' },
      { status: 409 },
    );
  }

  // Keep what this group has already written and ask only for the rest.
  const kept = force ? new Map<number, string>() : extractShotBlocks(group.markdown);
  const wanted = group.shot_numbers.filter((n) => !kept.has(n));
  if (wanted.length === 0) {
    return NextResponse.json({ index, written: group.shot_numbers, missing: [] });
  }

  let systemPrompt: string;
  let client: ReturnType<typeof getAnthropicClient>;
  try {
    systemPrompt = await loadSkill();
    client = getAnthropicClient();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message, code: 'WRITER_UNAVAILABLE' }, { status: 503 });
  }

  const split = splitPlan(storyboard.writing_plan);
  const { context, instruction } = buildShotsRequest({
    script: storyboard.source_input,
    head: split.head,
    geography: split.geography,
    totalShots: shots.length,
    shots: wanted,
  });

  // Each shot is paid for before it is written. A retry asks only for the
  // shots still missing, so it is charged only for those; whatever does not
  // come back is refunded below.
  const shotWord = (n: number) => `${n} shot${n === 1 ? '' : 's'}`;
  let charged = 0;
  try {
    charged = await debit(db, auth, shotsWritingCost(wanted.length), {
      storyboardId: id,
      note: `${shotWord(wanted.length)} written`,
    });
  } catch (err) {
    if (err instanceof InsufficientCreditsError) {
      return NextResponse.json(insufficientPayload(err), { status: 402 });
    }
    throw err;
  }
  const giveBack = (shotsNotWritten: number) => {
    const amount = Math.min(charged, shotsWritingCost(shotsNotWritten));
    if (amount <= 0) return Promise.resolve();
    return refund(db, auth, amount, { storyboardId: id, note: `${shotWord(shotsNotWritten)} not written` })
      .catch(() => { /* best effort */ });
  };

  const touch = () =>
    db.writingGroup
      .update({ where: { storyboard_id_index: { storyboard_id: id, index } }, data: { status: 'writing' } })
      .catch(() => { /* the marker is advisory */ });
  await touch();

  const encoder = new TextEncoder();
  const readable = new ReadableStream({
    async start(controller) {
      const send = (obj: Record<string, unknown>) => {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* client gone */ }
      };
      const heartbeat = setInterval(() => {
        try { controller.enqueue(encoder.encode(': heartbeat\n\n')); } catch { /* closed */ }
        // Keeps the in-progress marker fresh for as long as this is alive.
        void touch();
      }, 10000);

      try {
        const result = await streamSkill({
          client,
          system: systemPrompt,
          // ~1,400 tokens a block; this leaves a wide margin for six.
          maxTokens: 32000,
          // The script and plan are the same for every group on this board,
          // so they are cached: the first group pays, the rest read.
          user: [{ text: context, cache: true }, { text: instruction }],
          onText: (delta) => send({ type: 'chunk', index, text: delta }),
        });
        logWritingUsage('shots', id, result.usage, { group: index, shots: wanted });

        const { blocks, missing } = readGroupOutput(result.text, wanted);
        for (const [number, block] of blocks) kept.set(number, block);

        const markdown = group.shot_numbers
          .filter((n) => kept.has(n))
          .map((n) => kept.get(n)!)
          .join('\n\n');
        const written = group.shot_numbers.filter((n) => kept.has(n));

        await db.writingGroup.update({
          where: { storyboard_id_index: { storyboard_id: id, index } },
          data: {
            markdown,
            status: missing.length === 0 ? 'done' : 'partial',
            usage: result.usage,
          },
        });

        await giveBack(missing.length);
        send({ type: 'group_done', index, written, missing, markdown });
      } catch (err) {
        const rateLimited = err instanceof Anthropic.RateLimitError;
        const message = err instanceof Error ? err.message : String(err);
        await db.writingGroup
          .update({
            where: { storyboard_id_index: { storyboard_id: id, index } },
            data: { status: 'error' },
          })
          .catch(() => undefined);
        await giveBack(wanted.length);
        send({
          type: 'error',
          index,
          code: rateLimited ? 'RATE_LIMITED' : 'GENERATION_ERROR',
          message: rateLimited
            ? 'The model is rate limiting requests.'
            : `Writing shots failed: ${message}`,
        });
      } finally {
        clearInterval(heartbeat);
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
