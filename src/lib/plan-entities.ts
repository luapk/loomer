/**
 * The bible checkpoint: reading and editing entity entries in a plan.
 *
 * Between pass 1 and pass 2 the plan can be reviewed. The bible is the part
 * worth reviewing — every shot block quotes its descriptions word for word, so
 * a wrong age or a missing prop caught here is fixed once instead of in thirty
 * prompts and a set of reference stills.
 *
 * Edits are made to the plan's markdown in place. There is no second copy of
 * the bible to drift from the first: the text the user edits is the text the
 * shot writers are given.
 */

export type PlanEntityKind = 'character' | 'location' | 'prop';

export type PlanEntity = {
  id: string;
  kind: PlanEntityKind;
  /** The heading line as written, e.g. "#### CHAR-LEO — Leo". */
  heading: string;
  /** Everything under the heading, trimmed. */
  body: string;
};

const ENTITY_HEADING = /^(#{3,4})\s+`?((?:CHAR|LOC|PROP)-[A-Z0-9-]+)`?.*$/gm;
const ANY_HEADING = /^#{1,4}\s+/m;

function kindOf(id: string): PlanEntityKind {
  if (id.startsWith('CHAR-')) return 'character';
  if (id.startsWith('LOC-')) return 'location';
  return 'prop';
}

type Span = { id: string; heading: string; bodyStart: number; bodyEnd: number };

function entitySpans(plan: string): Span[] {
  ENTITY_HEADING.lastIndex = 0;
  const spans: Span[] = [];
  let match: RegExpExecArray | null;
  while ((match = ENTITY_HEADING.exec(plan)) !== null) {
    const bodyStart = match.index + match[0].length;
    // The entry runs to the next heading of any level: the next entity, the
    // next bible subsection, or the shot list.
    const rest = plan.slice(bodyStart);
    const next = rest.search(ANY_HEADING);
    spans.push({
      id: match[2]!,
      heading: match[0],
      bodyStart,
      bodyEnd: next === -1 ? plan.length : bodyStart + next,
    });
  }
  return spans;
}

/** Every bible entry in the plan, in document order. */
export function planEntities(plan: string): PlanEntity[] {
  return entitySpans(plan).map((span) => ({
    id: span.id,
    kind: kindOf(span.id),
    heading: span.heading.trim(),
    body: plan.slice(span.bodyStart, span.bodyEnd).trim(),
  }));
}

/**
 * Replaces one entry's text, leaving its heading and the rest of the plan
 * byte-for-byte as they were. Returns the plan unchanged if the ID isn't in it.
 */
export function replaceEntityBody(plan: string, id: string, body: string): string {
  const span = entitySpans(plan).find((s) => s.id === id);
  if (!span) return plan;
  // A line that starts with '#' would open a new section and cut the entry
  // short — or, worse, pose as a second shot list. Escape it so it stays text.
  const cleaned = body.trim().replace(/^(#{1,6}\s)/gm, '\\$1');
  return `${plan.slice(0, span.bodyStart)}\n\n${cleaned}\n\n${plan.slice(span.bodyEnd)}`;
}
