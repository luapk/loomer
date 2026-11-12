import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 800;

import { readFile, readdir } from 'fs/promises';
import { join } from 'path';
import { getDb } from '@/src/lib/db';
import { requireSession } from '@/src/lib/auth';
import { getAnthropicClient } from '@/src/lib/anthropic';
import { deriveTitle } from '@/src/lib/partial-markdown';
import { z } from 'zod';

const RequestSchema = z.object({
  script: z.string().min(1, 'Script cannot be empty'),
});

const SKILL_DIR = join(process.cwd(), 'skills', 'storyboard');
const MODEL = 'claude-sonnet-4-6';

async function loadSkill(): Promise<string> {
  let skillMd: string;
  try {
    skillMd = await readFile(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  } catch {
    throw new Error(
      'Storyboard skill not found at skills/storyboard/SKILL.md. ' +
        'Add the skill files to the skills/ directory before generating storyboards.',
    );
  }

  const parts = [skillMd];
  try {
    const refs = await readdir(join(SKILL_DIR, 'references'));
    for (const file of refs.filter((f) => f.endsWith('.md'))) {
      const content = await readFile(join(SKILL_DIR, 'references', file), 'utf-8');
      parts.push(`\n\n---\n\n## Reference: ${file}\n\n${content}`);
    }
  } catch {
    // references/ directory is optional
  }

  return parts.join('');
}

function jsonError(message: string, status: number, extra?: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ error: message, ...extra }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;

  const body: unknown = await request.json();
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('Invalid request', 400, { details: parsed.error.flatten() });
  }

  const { script } = parsed.data;

  let systemPrompt: string;
  try {
    systemPrompt = await loadSkill();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonError(message, 503, { code: 'SKILL_NOT_FOUND' });
  }

  let client;
  try {
    client = getAnthropicClient();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonError(message, 503, { code: 'MISSING_API_KEY' });
  }

  const storyboard = await getDb().storyboard.create({
    data: { title: 'Untitled', source_input: script, source_markdown: '', status: 'DRAFT', user_id: auth.uid },
  });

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
        // Use the prompt-caching beta so the ~97KB skill system prompt is cached
        // server-side. Cache TTL is 5 minutes — subsequent requests skip re-encoding
        // that prompt, cutting ~30% off time-to-first-token.
        const messageStream = client.beta.promptCaching.messages.stream({
          model: MODEL,
          // Sonnet 4.6's ceiling. A shot block runs ~1,400 tokens, so 20k
          // silently truncated boards at ~19 shots — this fits 45 with the
          // Bible on top. Safe because the request is streamed.
          max_tokens: 128000,
          system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: script }],
        });

        let fullText = '';

        // Persist as we stream.
        //
        // This function has a hard 800-second ceiling and a board near the
        // 45-shot limit can take longer than that to write. A Vercel timeout
        // kills the process outright — no exception, so the catch below never
        // runs and the finally never runs. Writing the markdown only after
        // finalMessage() therefore meant a timeout discarded the entire board,
        // including the ~30 minutes of output already streamed to the browser.
        //
        // Snapshots are throttled on both size and time so a long board costs
        // a bounded number of writes rather than one per token.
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

        messageStream.on('text', (textDelta) => {
          fullText += textDelta;
          send({ type: 'chunk', text: textDelta });
          const grown = fullText.length - persistedLength >= PERSIST_EVERY_CHARS;
          const stale = Date.now() - lastPersistAt >= PERSIST_EVERY_MS;
          // Deliberately not awaited — this handler is synchronous, and the
          // in-flight guard above keeps the writes serialised.
          if (grown || stale) void persistPartial();
        });

        const finalMessage = await messageStream.finalMessage();
        const markdown = fullText;

        // Truncation is silent otherwise: the markdown just stops mid-shot and
        // the parser reads a short board as if it were the whole thing.
        if (finalMessage.stop_reason === 'max_tokens') {
          send({
            type: 'warning',
            message: 'The storyboard hit the output limit and may be cut short — try a shorter script or fewer scenes.',
          });
        }

        const title = deriveTitle(markdown) ?? 'Untitled';
        const skillTriggered =
          markdown.includes('## Continuity Bible') || markdown.includes('### Shot 01');

        if (!skillTriggered) {
          await getDb().storyboard.update({
            where: { id: storyboard.id },
            data: { source_markdown: markdown, status: 'FAILED' },
          });
          send({
            type: 'error',
            message:
              'The storyboard skill did not trigger. Try rephrasing your prompt and including the word "storyboard".',
            code: 'SKILL_NOT_TRIGGERED',
          });
        } else {
          await getDb().storyboard.update({
            where: { id: storyboard.id },
            data: { title, source_markdown: markdown, status: 'DRAFT' },
          });
          send({ type: 'done', id: storyboard.id, title, markdown });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await getDb()
          .storyboard.update({ where: { id: storyboard.id }, data: { status: 'FAILED' } })
          .catch(() => undefined);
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
