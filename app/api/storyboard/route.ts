import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;

import { getDb } from '@/src/lib/db';
import { requireSession } from '@/src/lib/auth';
import { getAnthropicClient } from '@/src/lib/anthropic';
import { deriveTitle } from '@/src/lib/partial-markdown';
import { loadSkill } from '@/src/lib/skill-prompt';
import { streamSkill, logWritingUsage, type SkillUsage } from '@/src/lib/skill-stream';
import {
  buildPlanRequest,
  countShotBlocks,
  parseShotTable,
  planGroups,
  splitPlan,
} from '@/src/lib/writing-plan';
import { bibleMarkdownFromBoard } from '@/src/lib/bible-carry';
import {
  debit, debitUpTo, refund, insufficientPayload, InsufficientCreditsError,
  PLAN_CREDIT_COST,
} from '@/src/lib/credits';
import { shotsWritingCost } from '@/src/lib/board-cost';
import { z } from 'zod';
import { Prisma } from '@prisma/client';

const RequestSchema = z.object({
  script: z.string().min(1, 'Script cannot be empty'),
  /**
   * 'auto' plans first and fans the shots out; 'single' writes the whole board
   * in this one request, as before. 'single' exists as the fallback and for
   * comparing the two.
   */
  mode: z.enum(['auto', 'single']).default('auto'),
  /** An earlier board whose bible this one should continue from. */
  continueFrom: z.string().uuid().optional(),
});

function jsonError(message: string, status: number, extra?: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ error: message, ...extra }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Starts a storyboard.
 *
 * In the default mode this request writes only the plan: style lock, bible,
 * shot list, scene geography, audit. It finishes with a `plan` event listing
 * the shot groups, which the client then requests from
 * /api/storyboard/[id]/write-shots several at a time. No single request
 * carries the whole board any more, so none of them approaches the
 * 800-second limit that used to kill long ones.
 *
 * Two ways this still ends in a finished board from this request alone, both
 * reported with the old `done` event: the model wrote the shot blocks anyway,
 * or the shot list couldn't be read and the board was written in one pass.
 */
export async function POST(request: NextRequest) {
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;

  const body: unknown = await request.json();
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('Invalid request', 400, { details: parsed.error.flatten() });
  }

  const { script, mode, continueFrom } = parsed.data;

  let systemPrompt: string;
  try {
    systemPrompt = await loadSkill();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonError(message, 503, { code: 'SKILL_NOT_FOUND' });
  }

  let client: ReturnType<typeof getAnthropicClient>;
  try {
    client = getAnthropicClient();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonError(message, 503, { code: 'MISSING_API_KEY' });
  }

  // The bible to continue from, if any. Only the caller's own boards (or any,
  // for an admin): a bible is client work like the rest of the board.
  let existingBible: string | undefined;
  if (continueFrom) {
    const source = await getDb().storyboard.findUnique({
      where: { id: continueFrom },
      select: { user_id: true, parsed_json: true },
    });
    if (!source || (source.user_id !== auth.uid && auth.role !== 'ADMIN')) {
      return jsonError('The board to continue from was not found', 404, { code: 'CONTINUE_FROM_NOT_FOUND' });
    }
    existingBible = bibleMarkdownFromBoard(source.parsed_json) ?? undefined;
    if (!existingBible) {
      return jsonError('The board to continue from has no bible yet', 422, { code: 'CONTINUE_FROM_EMPTY' });
    }
  }

  const storyboard = await getDb().storyboard.create({
    data: { title: 'Untitled', source_input: script, source_markdown: '', status: 'DRAFT', user_id: auth.uid },
  });

  // The plan is paid for before the model is asked. Its shots are charged as
  // they are written, by /write-shots, once the plan says how many there are.
  let planCharge = 0;
  try {
    planCharge = await debit(getDb(), auth, PLAN_CREDIT_COST, { storyboardId: storyboard.id, note: 'Board plan' });
  } catch (err) {
    // Nothing was written, so there is no board to keep.
    await getDb().storyboard.delete({ where: { id: storyboard.id } }).catch(() => undefined);
    if (err instanceof InsufficientCreditsError) {
      const { error, ...rest } = insufficientPayload(err);
      return jsonError(error, 402, rest);
    }
    throw err;
  }
  const refundPlan = () =>
    refund(getDb(), auth, planCharge, { storyboardId: storyboard.id, note: 'Board plan failed' })
      .catch(() => { /* best effort */ });

  const encoder = new TextEncoder();

  const readable = new ReadableStream({
    async start(controller) {
      // Swallow enqueue errors — a disconnected client must not abort the
      // generation mid-run (the result is saved to DB and recoverable via the
      // init id sent below).
      const send = (obj: Record<string, unknown>) => {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { /* client gone */ }
      };

      const heartbeat = setInterval(() => {
        try { controller.enqueue(encoder.encode(': heartbeat\n\n')); } catch { /* closed */ }
      }, 10000);

      // Send the storyboard ID immediately so the client can recover if the
      // SSE stream is interrupted (e.g. browser backgrounded on mobile).
      send({ type: 'init', id: storyboard.id });

      try {
        let fullText = '';

        // Persist as we stream. A Vercel timeout kills the process outright —
        // no exception, no finally — so anything not yet written is lost.
        // Throttled on size and time so the number of writes stays bounded.
        const PERSIST_EVERY_CHARS = 4000;
        const PERSIST_EVERY_MS = 8000;
        let persistedLength = 0;
        let lastPersistAt = Date.now();
        let persistInFlight = false;

        const persistPartial = async () => {
          // One write at a time: overlapping updates on the same row would
          // race and could land an older snapshot last.
          if (persistInFlight || fullText.length === persistedLength) return;
          persistInFlight = true;
          const snapshot = fullText;
          const partialTitle = deriveTitle(snapshot);
          try {
            await getDb().storyboard.update({
              where: { id: storyboard.id },
              data: {
                source_markdown: snapshot,
                ...(partialTitle ? { title: partialTitle } : {}),
              },
            });
            persistedLength = snapshot.length;
            lastPersistAt = Date.now();
          } catch {
            // Best effort. A failed snapshot must not abort a generation that
            // is otherwise going fine.
          } finally {
            persistInFlight = false;
          }
        };

        const onText = (delta: string) => {
          fullText += delta;
          send({ type: 'chunk', text: delta });
          const grown = fullText.length - persistedLength >= PERSIST_EVERY_CHARS;
          const stale = Date.now() - lastPersistAt >= PERSIST_EVERY_MS;
          // Deliberately not awaited — this handler is synchronous, and the
          // in-flight guard above keeps the writes serialised.
          if (grown || stale) void persistPartial();
        };

        const meta: Record<string, SkillUsage> = {};
        const saveMeta = () =>
          getDb()
            .storyboard.update({ where: { id: storyboard.id }, data: { writing_meta: meta } })
            .catch(() => undefined);

        /** The whole board in one request — the original path. */
        const writeSinglePass = async (): Promise<{ markdown: string; usage: SkillUsage }> => {
          const result = await streamSkill({
            client,
            system: systemPrompt,
            // Sonnet 4.6's ceiling. A shot block runs ~1,400 tokens, so this
            // fits 45 shots with the bible on top. Safe because it streams.
            maxTokens: 128000,
            user: [{ text: script }],
            onText,
          });
          logWritingUsage('single', storyboard.id, result.usage);
          meta['single'] = result.usage;
          return { markdown: result.text, usage: result.usage };
        };

        /** Finishes a board that this request wrote in full. */
        const finishWhole = async (markdown: string, usage: SkillUsage) => {
          // Truncation is silent otherwise: the markdown just stops mid-shot
          // and the parser reads a short board as if it were the whole thing.
          if (usage.stop_reason === 'max_tokens') {
            send({
              type: 'warning',
              message: 'This one ran long and may be cut short. Try a shorter script or fewer scenes.',
            });
          }
          const title = deriveTitle(markdown) ?? 'Untitled';
          const skillTriggered =
            markdown.includes('## Continuity Bible') || markdown.includes('### Shot 01');
          if (!skillTriggered) {
            await getDb().storyboard.update({
              where: { id: storyboard.id },
              data: { source_markdown: markdown, status: 'FAILED', writing_meta: meta },
            });
            await refundPlan();
            send({
              type: 'error',
              message:
                'The storyboard skill did not trigger. Try rephrasing your prompt and including the word "storyboard".',
              code: 'SKILL_NOT_TRIGGERED',
            });
            return;
          }
          await getDb().storyboard.update({
            where: { id: storyboard.id },
            data: { title, source_markdown: markdown, status: 'DRAFT', writing_meta: meta },
          });
          // This request wrote the shots itself, so their price is only known
          // now. The usual path charges them before they are written.
          const shotsWritten = countShotBlocks(markdown);
          await debitUpTo(getDb(), auth, shotsWritingCost(shotsWritten), {
            storyboardId: storyboard.id,
            note: `${shotsWritten} shot${shotsWritten === 1 ? '' : 's'} written`,
          }).catch(() => { /* the board is written; a ledger hiccup must not lose it */ });
          send({ type: 'done', id: storyboard.id, title, markdown });
        };

        if (mode === 'single') {
          const whole = await writeSinglePass();
          await finishWhole(whole.markdown, whole.usage);
          return;
        }

        // ── Pass 1: the plan ────────────────────────────────────────────────
        const planResult = await streamSkill({
          client,
          system: systemPrompt,
          // Room for a large bible and a 45-row shot list several times over.
          // Deliberately not tight: if the model writes the shot blocks here
          // despite being asked not to, the board is complete and is used.
          maxTokens: 128000,
          user: [{ text: buildPlanRequest(script, existingBible) }],
          onText,
        });
        logWritingUsage('plan', storyboard.id, planResult.usage);
        meta['plan'] = planResult.usage;

        const planText = planResult.text;

        // The model wrote the whole board anyway. Nothing left to fan out.
        if (countShotBlocks(planText) > 0) {
          const split = splitPlan(planText);
          // Scene geography is a planning note, not part of the template.
          const whole = split.geography ? planText.replace(split.geography, '').replace(/\n{3,}/g, '\n\n') : planText;
          await finishWhole(whole, planResult.usage);
          return;
        }

        const shots = parseShotTable(planText);
        if (!shots) {
          // No shot list to divide. Rather than fail, write the board the way
          // it was always written. The plan's text is discarded: the client
          // is told to clear what it has shown so far.
          send({ type: 'reset', reason: 'The shot list could not be read, so the board is being written in one pass.' });
          fullText = '';
          persistedLength = 0;
          const whole = await writeSinglePass();
          await finishWhole(whole.markdown, whole.usage);
          return;
        }

        const split = splitPlan(planText);
        const groups = planGroups(shots);
        const title = deriveTitle(planText) ?? 'Untitled';

        await getDb().$transaction([
          getDb().writingGroup.deleteMany({ where: { storyboard_id: storyboard.id } }),
          getDb().writingGroup.createMany({
            data: groups.map((group) => ({
              storyboard_id: storyboard.id,
              index: group.index,
              shot_numbers: group.shots,
            })),
          }),
          getDb().storyboard.update({
            where: { id: storyboard.id },
            data: {
              title,
              writing_plan: planText,
              // The plan's shipping part, so a board abandoned here still
              // opens to its bible and shot list.
              source_markdown: split.head,
              status: 'DRAFT',
              writing_meta: meta,
            },
          }),
        ]);

        send({
          type: 'plan',
          id: storyboard.id,
          title,
          head: split.head,
          totalShots: shots.length,
          groups,
        });
        void saveMeta();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await getDb()
          .storyboard.update({ where: { id: storyboard.id }, data: { status: 'FAILED' } })
          .catch(() => undefined);
        await refundPlan();
        send({ type: 'error', message: `Generation failed: ${message}`, code: 'GENERATION_ERROR' });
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

/**
 * The caller's parsed boards, newest first — the choices for "continue from".
 * Only boards with a bible are listed, since that is what gets carried.
 */
export async function GET() {
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;

  const boards = await getDb().storyboard.findMany({
    where: { user_id: auth.uid, parsed_json: { not: Prisma.DbNull } },
    orderBy: { updated_at: 'desc' },
    take: 30,
    select: { id: true, title: true, shot_count: true, updated_at: true },
  });
  return NextResponse.json({ boards });
}
