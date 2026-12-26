/**
 * Salvaging a storyboard whose writing stage was cut off.
 *
 * The writing call runs inside a Vercel function with a hard 800-second
 * ceiling. A board near the 45-shot limit can take longer than that to write,
 * and when the function is killed there is no exception and no chance to save
 * — so the markdown used to be written only once, after the stream completed,
 * and a timeout discarded every token of it.
 *
 * The route now persists as it streams. That leaves a different problem: a
 * snapshot taken mid-stream almost always ends in the middle of a shot block,
 * and feeding a half-written block to the parser produces a shot with missing
 * grammar and a truncated key frame prompt. So before a partial board is
 * parsed it gets trimmed back to its last structurally complete shot.
 */

const SHOT_HEADING = /^###\s+Shot\s+\d+/gim;

/** Sections the skill writes after the per-shot blocks. */
const CLOSING_SECTION = /^##\s+Followability audit/im;

export type PartialBoard = {
  /** Markdown trimmed to the last complete shot, safe to parse. */
  markdown: string;
  /** Shot blocks retained. */
  shotsKept: number;
  /** True when the source looked finished and nothing was trimmed. */
  complete: boolean;
  /** True when a trailing incomplete shot block was dropped. */
  trimmed: boolean;
};

/**
 * Whether the markdown reached its closing section.
 *
 * The audit is the last thing the skill writes, so its presence means the
 * stream finished rather than being cut.
 */
export function looksComplete(markdown: string): boolean {
  return CLOSING_SECTION.test(markdown);
}

/** Byte offsets of every `### Shot NN` heading. */
function shotHeadingOffsets(markdown: string): number[] {
  SHOT_HEADING.lastIndex = 0;
  const offsets: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = SHOT_HEADING.exec(markdown)) !== null) {
    offsets.push(match.index);
  }
  return offsets;
}

/**
 * A shot block is only usable if it got as far as its key frame prompt — that
 * is the field the whole image pipeline runs on, and the skill writes it last
 * within the block.
 */
export function blockIsComplete(block: string): boolean {
  if (!/####\s+Key frame prompt/i.test(block)) return false;
  // The heading alone isn't enough; there must be prose under it.
  const body = block.split(/####\s+Key frame prompt/i)[1] ?? '';
  return body.trim().length >= 80;
}

/**
 * Trims a possibly-truncated board back to something the parser can read.
 *
 * A complete board is returned untouched. An interrupted one is cut just
 * before the first shot block that didn't finish, so every shot that survives
 * is whole.
 */
export function trimToLastCompleteShot(markdown: string): PartialBoard {
  const offsets = shotHeadingOffsets(markdown);

  if (offsets.length === 0) {
    // Cut before the first shot block was written — the bible may be there,
    // but there is no shot list to salvage.
    return { markdown, shotsKept: 0, complete: looksComplete(markdown), trimmed: false };
  }

  if (looksComplete(markdown)) {
    return { markdown, shotsKept: offsets.length, complete: true, trimmed: false };
  }

  // Walk the blocks and find the first one that isn't whole.
  for (let i = 0; i < offsets.length; i++) {
    const start = offsets[i]!;
    const end = offsets[i + 1] ?? markdown.length;
    if (blockIsComplete(markdown.slice(start, end))) continue;

    // Block i is incomplete — keep everything before it.
    return {
      markdown: markdown.slice(0, start).trimEnd(),
      shotsKept: i,
      complete: false,
      trimmed: true,
    };
  }

  // Every block is complete, but the audit never arrived. Nothing to trim:
  // the shots themselves are all usable.
  return { markdown, shotsKept: offsets.length, complete: false, trimmed: false };
}

/** The board's title from its H1, if it has been written yet. */
export function deriveTitle(markdown: string): string | null {
  const match = /^#\s+(.+)$/m.exec(markdown);
  const raw = match?.[1]?.trim();
  if (!raw) return null;
  return raw.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}
