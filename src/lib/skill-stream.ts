/**
 * One streamed request to the storyboard skill.
 *
 * Shared by the plan request and every shot-group request so they all send
 * the system prompt the same way — identical bytes, identical cache settings —
 * and all report what the request cost and how long it took to start.
 */
import Anthropic from '@anthropic-ai/sdk';

export const WRITING_MODEL = 'claude-sonnet-4-6';

/**
 * The installed SDK (0.30) predates the one-hour cache TTL, so its
 * cache-control type has no `ttl` field. The API accepts it. This widens the
 * type by one optional field; it is structurally assignable to the SDK's.
 */
type CacheControl = { type: 'ephemeral'; ttl?: '1h' };

export type SkillUsage = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  /** Milliseconds from sending the request to the first text. */
  ttft_ms: number | null;
  total_ms: number;
  stop_reason: string | null;
  /** False when the one-hour cache TTL was refused and the default was used. */
  long_cache: boolean;
};

export type SkillStreamInput = {
  client: Anthropic;
  system: string;
  /**
   * Text for the user turn. A block with `cache: true` ends a cached prefix:
   * put what repeats across requests first and mark it, and what varies last.
   */
  user: { text: string; cache?: boolean }[];
  maxTokens: number;
  onText: (delta: string) => void;
};

/**
 * Streams one request and resolves with the full text and its usage.
 *
 * The skill is ~25k tokens. Pass 2 sends it once per shot group, several at a
 * time and minutes apart from the plan request, so it is cached for an hour
 * rather than the default five minutes: the five-minute entry was routinely
 * gone by the time the next request needed it.
 *
 * If the API refuses the request outright before any text arrives, it is sent
 * once more with the default TTL. That covers an account or endpoint that
 * doesn't take the one-hour option without failing the whole board over a
 * cache setting.
 */
export async function streamSkill(input: SkillStreamInput): Promise<{ text: string; usage: SkillUsage }> {
  try {
    return await run(input, true);
  } catch (err) {
    // run() rethrows a 400 that arrives after text as a plain Error, so this
    // only matches a request refused before anything was written.
    if (err instanceof Anthropic.BadRequestError) {
      return run(input, false);
    }
    throw err;
  }
}

async function run(
  input: SkillStreamInput,
  longCache: boolean,
): Promise<{ text: string; usage: SkillUsage }> {
  const cacheControl: CacheControl = longCache
    ? { type: 'ephemeral', ttl: '1h' }
    : { type: 'ephemeral' };

  const startedAt = Date.now();
  let firstTextAt: number | null = null;
  let text = '';

  const stream = input.client.beta.promptCaching.messages.stream({
    model: WRITING_MODEL,
    max_tokens: input.maxTokens,
    system: [{ type: 'text', text: input.system, cache_control: cacheControl }],
    messages: [
      {
        role: 'user',
        content: input.user.map((block) => ({
          type: 'text' as const,
          text: block.text,
          ...(block.cache ? { cache_control: cacheControl } : {}),
        })),
      },
    ],
  });

  stream.on('text', (delta) => {
    if (firstTextAt === null) firstTextAt = Date.now();
    text += delta;
    input.onText(delta);
  });

  let final;
  try {
    final = await stream.finalMessage();
  } catch (err) {
    // A 400 after text has streamed is not a rejected cache setting; don't
    // let the caller retry and write the same shots twice.
    if (firstTextAt !== null && err instanceof Anthropic.BadRequestError) {
      throw new Error(err.message);
    }
    throw err;
  }

  const usage: SkillUsage = {
    input_tokens: final.usage.input_tokens,
    output_tokens: final.usage.output_tokens,
    cache_creation_input_tokens: final.usage.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens: final.usage.cache_read_input_tokens ?? 0,
    ttft_ms: firstTextAt === null ? null : firstTextAt - startedAt,
    total_ms: Date.now() - startedAt,
    stop_reason: final.stop_reason,
    long_cache: longCache,
  };
  return { text, usage };
}

/**
 * Logs a writing request's cost and timing as one JSON line.
 *
 * Until this existed there was no way to say where the writing stage's ten
 * minutes went — whether the cache was hitting, how long the first token took,
 * how many tokens a board actually is.
 */
export function logWritingUsage(label: string, storyboardId: string, usage: SkillUsage, extra?: Record<string, unknown>): void {
  console.log(JSON.stringify({ event: 'writing_usage', label, storyboard_id: storyboardId, ...usage, ...extra }));
}
