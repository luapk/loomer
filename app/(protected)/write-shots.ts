'use client';

import { runGroups, type GroupOutcome } from '@/src/lib/group-scheduler';

/** A group of shots written by one pass-2 request. */
export type WritingGroupInfo = {
  index: number;
  shots: number[];
  /** Complete blocks the server already holds for this group. */
  markdown?: string;
  written?: number[];
};

export type WritingPlanInfo = {
  id: string;
  title: string;
  /** The plan's shipping part: title through the shot list. */
  head: string;
  totalShots: number;
  groups: WritingGroupInfo[];
};

/** Requests in flight at once. Halved automatically if the model rate limits. */
export const WRITE_CONCURRENCY = 5;
const ATTEMPTS_PER_GROUP = 3;
/** The server heartbeats every 10s; a minute of silence means it is gone. */
const STALL_MS = 60_000;

/**
 * Reads a server-sent event stream, calling `onEvent` for each data event.
 *
 * Resolves when the stream ends. Rejects if it goes silent for STALL_MS — the
 * function behind it has been killed, and waiting for the socket to notice can
 * take far longer than a user will.
 */
export async function readEvents(
  res: Response,
  onEvent: (event: Record<string, unknown>) => void,
  registerCancel?: (cancel: () => void) => void,
): Promise<void> {
  if (!res.body) throw new Error('No response body');
  const reader = res.body.getReader();
  registerCancel?.(() => { void reader.cancel().catch(() => undefined); });
  const decoder = new TextDecoder();
  let buffer = '';
  let lastBytesAt = Date.now();
  let stalled = false;
  const watchdog = setInterval(() => {
    if (Date.now() - lastBytesAt < STALL_MS) return;
    stalled = true;
    void reader.cancel().catch(() => undefined);
  }, 5000);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      lastBytesAt = Date.now();
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        if (!part.startsWith('data: ')) continue;
        onEvent(JSON.parse(part.slice(6)) as Record<string, unknown>);
      }
    }
  } finally {
    clearInterval(watchdog);
  }
  if (stalled) throw new Error('The connection went silent');
}

/**
 * Writes every incomplete shot group, several at a time.
 *
 * Returns the shot numbers that could not be written after all retries. The
 * server keeps whatever each group did manage, so calling this again later
 * picks up only what is still missing.
 */
export async function writeShotGroups(opts: {
  id: string;
  groups: WritingGroupInfo[];
  /** Live text for a group: what the server holds plus what is streaming. */
  onText: (index: number, text: string) => void;
  onGroupSettled: (index: number, written: number[]) => void;
  onConcurrency?: (concurrency: number) => void;
  cancelled: () => boolean;
  /** Receives a function that aborts the in-flight requests. */
  registerCancel: (cancel: () => void) => void;
}): Promise<{ missing: number[]; outOfCredits: boolean }> {
  // A group refused for lack of credits. No point asking for the rest: they
  // would be refused too, and retrying only delays saying so.
  let outOfCredits = false;
  const cancels = new Set<() => void>();
  opts.registerCancel(() => cancels.forEach((cancel) => cancel()));

  const written = new Map<number, number[]>();
  for (const group of opts.groups) written.set(group.index, group.written ?? []);

  const pending = opts.groups.filter(
    (group) => (group.written?.length ?? 0) < group.shots.length,
  );

  const runOne = async (group: WritingGroupInfo, started: () => void): Promise<GroupOutcome> => {
    // 'done' here only tells the scheduler to stop asking. The group stays
    // unwritten and is reported as missing below.
    if (outOfCredits) return 'done';
    let res: Response;
    try {
      res = await fetch(`/api/storyboard/${opts.id}/write-shots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ index: group.index }),
      });
    } catch {
      return 'retry';
    }
    if (res.status === 402) {
      outOfCredits = true;
      return 'done';
    }
    if (res.status === 429) return 'rate_limited';
    // Someone else is writing this group; ask again shortly.
    if (res.status === 409) return 'busy';
    if (!res.ok) return 'retry';

    // Already complete on the server: it answers with plain JSON.
    if ((res.headers.get('content-type') ?? '').includes('application/json')) {
      const data = (await res.json()) as { written?: number[] };
      written.set(group.index, data.written ?? group.shots);
      opts.onGroupSettled(group.index, data.written ?? group.shots);
      started();
      return 'done';
    }

    // What this group already had, so the live view doesn't blank on a retry.
    const base = group.markdown?.trim() ? `${group.markdown.trim()}\n\n` : '';
    let streamed = '';
    let outcome: GroupOutcome = 'retry';
    let cancel: (() => void) | null = null;

    try {
      await readEvents(
        res,
        (event) => {
          if (event['type'] === 'chunk') {
            if (streamed === '') started();
            streamed += event['text'] as string;
            opts.onText(group.index, base + streamed);
          } else if (event['type'] === 'group_done') {
            const done = (event['written'] as number[] | undefined) ?? [];
            const missing = (event['missing'] as number[] | undefined) ?? [];
            const markdown = (event['markdown'] as string | undefined) ?? '';
            // Carry the server's merged result into any later retry.
            group.markdown = markdown;
            group.written = done;
            written.set(group.index, done);
            opts.onText(group.index, markdown);
            opts.onGroupSettled(group.index, done);
            outcome = missing.length === 0 ? 'done' : 'retry';
          } else if (event['type'] === 'error') {
            outcome = event['code'] === 'RATE_LIMITED' ? 'rate_limited' : 'retry';
          }
        },
        (fn) => { cancel = fn; cancels.add(fn); },
      );
    } catch {
      // Stalled or dropped. The server may have saved the group regardless;
      // the retry asks it and gets a JSON answer if so.
      outcome = 'retry';
    } finally {
      if (cancel) cancels.delete(cancel);
    }
    return outcome;
  };

  let reported = WRITE_CONCURRENCY;
  const result = await runGroups({
    items: pending,
    concurrency: WRITE_CONCURRENCY,
    attempts: ATTEMPTS_PER_GROUP,
    cancelled: opts.cancelled,
    run: async (group, started) => {
      const outcome = await runOne(group, started);
      if (outcome === 'rate_limited' && reported > 1) {
        reported = Math.max(1, Math.floor(reported / 2));
        opts.onConcurrency?.(reported);
      }
      return outcome;
    },
  });
  void result;

  const missing: number[] = [];
  for (const group of opts.groups) {
    const done = new Set(written.get(group.index) ?? []);
    for (const shot of group.shots) if (!done.has(shot)) missing.push(shot);
  }
  return { missing: missing.sort((a, b) => a - b), outOfCredits };
}
