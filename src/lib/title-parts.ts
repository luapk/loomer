/**
 * How a project's name is set on screen: a short name, and a quieter line
 * under it.
 *
 * Titles arrive as one string, often long ("Wrong Midnight, the Fuse to the
 * Ship"). Set whole at display size they wrap into a ragged stack and truncate
 * mid-thought in a list. The name is the first three words at most; whatever
 * follows becomes the line beneath.
 *
 * Nothing is stored differently. Renaming still edits the one title.
 */

const MINOR_WORDS = new Set([
  'a', 'an', 'the', 'and', 'but', 'or', 'for', 'nor', 'on', 'at', 'to', 'by', 'in', 'of', 'up', 'as', 'with', 'from',
]);

/** The most words a name may run to. */
export const NAME_WORDS = 3;

/**
 * "WRONG MIDNIGHT, the fuse TO the ship" → "Wrong Midnight, the Fuse to the Ship".
 * A capital the author put inside a word is theirs to keep: "iO", "McCoy".
 */
export function toTitleCase(text: string): string {
  const shouted = !/[a-z]/.test(text);
  return text.replace(/[^\s-]+/g, (word, offset: number) => {
    if (!shouted && /[A-Z]/.test(word.slice(1)) && /[a-z]/.test(word)) return word;
    const lower = word.toLowerCase();
    return offset === 0 || !MINOR_WORDS.has(lower) ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
  });
}

/** Where a title already says "name, then the rest": a dash, colon, comma or bar. */
const BREAK = /\s+[—–-]+\s+|\s*[:|]\s+|,\s+/;

/** The first sentence of a paragraph, for when a title has no second half. */
function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return (/^.*?[.!?](?=\s|$)/.exec(flat)?.[0] ?? flat).trim();
}

export interface TitleParts {
  /** Three words at most, in title case. */
  name: string;
  /** The rest of the title in title case, or the summary's first sentence. Empty when there is neither. */
  line: string;
}

/**
 * Splits a title into its name and the line under it. `summary` is used for
 * the line only when the title itself has nothing left over.
 */
export function titleParts(title: string, summary?: string | null): TitleParts {
  const flat = title.replace(/\s+/g, ' ').trim();
  if (!flat) return { name: '', line: '' };

  const at = BREAK.exec(flat);
  const head = at ? flat.slice(0, at.index) : flat;
  const tail = at ? flat.slice(at.index + at[0].length) : '';

  const words = head.split(' ');
  let keep = Math.min(words.length, NAME_WORDS);
  if (words.length > NAME_WORDS) {
    // A name does not end on "and" or "the": "Leo and the Dolphin" is "Leo".
    while (keep > 1 && MINOR_WORDS.has((words[keep - 1] ?? '').toLowerCase())) keep--;
  }
  const name = toTitleCase(words.slice(0, keep).join(' '));
  const rest = [words.slice(keep).join(' '), tail].filter(Boolean).join(', ');
  const line = rest ? toTitleCase(rest) : summary ? firstSentence(summary) : '';
  return { name, line };
}
