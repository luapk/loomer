import { NextRequest, NextResponse } from 'next/server';
import Anthropic from '@anthropic-ai/sdk';
import { Prisma } from '@prisma/client';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { getReferenceStills, getShotFrames } from '@/src/lib/frame-store';
import {
  describeShotForCheck, mergeIssues, planChecks, referenceIdsFor,
} from '@/src/lib/continuity-plan';
import type { ParsedStoryboard } from '@/src/schema/storyboard';
import type { ShotKeyFrames } from '@/app/api/storyboard/[id]/generate-shots/route';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export interface ContinuityIssue {
  shot_number: number;
  related_shots?: number[];
  type: 'screen_direction' | 'eyeline' | 'spatial' | 'prop' | 'identity' | 'state' | 'other';
  description: string;
  severity: 'warning' | 'error';
}

export interface ContinuityCheckResult {
  issues: ContinuityIssue[];
  checked_shots: number;
  /** Cuts between two rendered frames that were looked at. */
  checked_cuts?: number;
  /** Checks that could not be run, so their cuts are unchecked. */
  failed_checks?: number;
  summary: string;
}

async function fetchImageAsBase64(url: string): Promise<{ data: string; mimeType: 'image/jpeg' | 'image/png' } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? 'image/jpeg';
    const rawMime = contentType.split(';')[0]?.trim() ?? 'image/jpeg';
    const mimeType: 'image/jpeg' | 'image/png' = rawMime === 'image/png' ? 'image/png' : 'image/jpeg';
    const data = Buffer.from(await res.arrayBuffer()).toString('base64');
    return { data, mimeType };
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = `You are a professional film continuity supervisor with deep knowledge of the 180-degree rule, eyeline matching, screen direction, and spatial geography.

You will be shown a sequence of storyboard frames from a single scene (same location), along with their shot metadata. Your job is to identify continuity violations — specifically cases where the visual execution breaks spatial logic the viewer would track.

Each shot's metadata includes its DECLARED film grammar: the line of interest (axis), the camera's triangle-system position, screen direction, and the 30-degree adjacency note. Treat the declared grammar as the ground truth the rendered frame must satisfy — check the image AGAINST it, not just against the neighbouring images.

Check for:
1. **180-degree rule violations** — characters swapping screen sides (left↔right) between cuts, without an axis-crossing shot. Use the declared line of interest: if the camera is declared on one side of the axis, verify the rendered frame is consistent with that side.
2. **Eyeline mismatches** — in dialogue, if A looks screen-right toward B, then B should look screen-left toward A; flag reversals
3. **Spatial geography** — a character or object placed near one part of the room in one shot appearing in an inconsistent position in the next; also flag frames whose staging contradicts their own declared triangle position (e.g. declared external reverse but rendered head-on)
4. **Screen direction** — a character moving left-to-right should continue left-to-right in the next shot (unless cut away); verify the rendered frame matches its declared screen direction
5. **Character-to-camera distance** — a declared CU that renders as a wide, or vice versa, breaks the scene's spatial rhythm; flag only clear mismatches

6. **Identity** — where approved reference stills are supplied, each character in a frame must be recognisably the person in their reference: face, age, build, hair. Flag a frame where they are not, with type "identity"
7. **Story state** — some shots list what must be true at that point in the story (a prop's condition, who is bound, what has changed). Flag a frame that contradicts its own stated state, with type "state"

Do NOT flag:
- Differences that are intentional cut-aways or inserts
- Changes between different scenes or locations
- POV or subjective shots that naturally break the axis
- Style inconsistencies (those are a separate concern)

Be precise: name which characters are affected and which shot numbers are in conflict.
Description must be ≤8 words — terse, specific, no filler. E.g. "Leo swaps to screen-right vs shot 3."

Respond with JSON only — no prose outside the JSON block:
{
  "issues": [
    {
      "shot_number": <the shot with the violation>,
      "related_shots": [<other shot numbers involved>],
      "type": "screen_direction" | "eyeline" | "spatial" | "prop" | "identity" | "state" | "other",
      "description": "<clear, specific description referencing character names and shot numbers>",
      "severity": "error" | "warning"
    }
  ],
  "summary": "<one sentence: total issues found or clean>"
}`;

const CUT_PROMPT = `You are a professional film continuity supervisor.

You will be shown pairs of storyboard frames. Each pair sits either side of a cut between two different scenes or locations, in the order a viewer sees them. Room geography does not carry across such a cut, so do NOT check the 180-degree rule, room layout or eyelines between the two frames.

Check what does carry across the cut:
1. **Identity** — a character who appears in both frames must be the same person in both. Where approved reference stills are supplied, every character must be recognisably the person in their reference: face, age, build, hair. Type "identity"
2. **Wardrobe and carried props** — what a character wears or holds persists across the cut unless the shot metadata says it changed. Type "prop"
3. **Story state** — some shots list what must be true at that point in the story. Flag a frame that contradicts its own stated state. Type "state"
4. **Direction of travel** — when the action is continuous (a character leaves one frame and arrives in the next), they keep moving the same way across the screen. Type "screen_direction"
5. **Match cuts** — when the metadata declares a match cut, the two compositions should align: subject size and position in frame. Type "spatial"

Do NOT flag:
- A change the metadata itself describes (a costume change, a time jump, a transformation)
- Differences in lighting, palette or location between the two frames — they are different scenes
- Style inconsistencies

Attribute each issue to the frame that is wrong; when it is the pair that disagrees, use the second frame and list the first in related_shots.
Description must be ≤8 words — terse, specific, no filler. E.g. "Man's beard missing vs shot 4."

Respond with JSON only — no prose outside the JSON block:
{
  "issues": [
    {
      "shot_number": <the shot with the violation>,
      "related_shots": [<other shot numbers involved>],
      "type": "screen_direction" | "spatial" | "prop" | "identity" | "state" | "other",
      "description": "<specific, naming the character and shot numbers>",
      "severity": "error" | "warning"
    }
  ],
  "summary": "<one sentence>"
}`;

type Shot = ParsedStoryboard['shots'][number];
type Image = { data: string; mimeType: 'image/jpeg' | 'image/png' };
type Content = Exclude<Anthropic.MessageParam['content'], string>;

const imageBlock = (img: Image): Content[number] =>
  ({ type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } });

/** One check: the frames it covers, and what it found. Throws if the model call fails. */
async function runCheck({
  anthropic, system, intro, shots, parsed, frameImage, references,
}: {
  anthropic: Anthropic;
  system: string;
  intro: string;
  shots: Shot[];
  parsed: ParsedStoryboard;
  frameImage: (shotNumber: number) => Promise<Image | null>;
  references: { name: string; img: Image }[];
}): Promise<{ shots: number[]; issues: ContinuityIssue[] }> {
  const framed = (
    await Promise.all(shots.map(async (shot) => ({ shot, img: await frameImage(shot.shot_number) })))
  ).filter((x): x is { shot: Shot; img: Image } => x.img !== null);
  if (framed.length < 2) return { shots: [], issues: [] };

  const content: Content = [];
  if (references.length > 0) {
    content.push({
      type: 'text',
      text: 'Approved reference stills. These are not frames from the film; they fix what each character or prop looks like.\n',
    });
    for (const ref of references) {
      content.push({ type: 'text', text: `Reference — ${ref.name}:` });
      content.push(imageBlock(ref.img));
    }
  }
  content.push({ type: 'text', text: intro });
  for (const { shot, img } of framed) {
    content.push({ type: 'text', text: `\n${describeShotForCheck(parsed, shot)}` });
    content.push(imageBlock(img));
  }

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1000,
    system,
    messages: [{ role: 'user', content }],
  });

  const text = response.content.find((b): b is Anthropic.TextBlock => b.type === 'text')?.text ?? '';
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  const shown = framed.map(({ shot }) => shot.shot_number);
  if (!jsonMatch) return { shots: shown, issues: [] };
  try {
    const body = JSON.parse(jsonMatch[0]) as { issues?: ContinuityIssue[] };
    return { shots: shown, issues: Array.isArray(body.issues) ? body.issues : [] };
  } catch {
    return { shots: shown, issues: [] };
  }
}

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const db = getDb();
  const accessError = await assertStoryboardAccess(db, id, auth);
  if (accessError) return accessError;

  const storyboard = await db.storyboard.findUnique({
    where: { id },
    select: { parsed_json: true },
  });
  if (!storyboard?.parsed_json) {
    return NextResponse.json({ error: 'Storyboard not parsed' }, { status: 422 });
  }
  const frames = await getShotFrames(db, id);
  if (Object.keys(frames).length === 0) {
    return NextResponse.json({ error: 'No boards generated yet' }, { status: 422 });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'ANTHROPIC_API_KEY not set' }, { status: 503 });
  }

  const parsed = storyboard.parsed_json as unknown as ParsedStoryboard;
  const shotKeyFrames = frames as ShotKeyFrames;
  const isRendered = (n: number) => {
    const frame = shotKeyFrames[String(n)];
    return frame?.status === 'done' && Boolean(frame.url);
  };

  const plan = planChecks(parsed.shots, isRendered);
  if (plan.cutCount === 0) {
    return NextResponse.json({
      issues: [],
      checked_shots: 0,
      checked_cuts: 0,
      summary: 'Need at least 2 generated boards to check continuity.',
    } satisfies ContinuityCheckResult);
  }

  // Every image is fetched once however many checks it appears in.
  const cache = new Map<string, Promise<Image | null>>();
  const load = (url: string) => {
    let hit = cache.get(url);
    if (!hit) { hit = fetchImageAsBase64(url); cache.set(url, hit); }
    return hit;
  };
  const frameImage = (shotNumber: number) => {
    const url = shotKeyFrames[String(shotNumber)]?.url;
    return url ? load(url) : Promise.resolve(null);
  };

  const refStills = await getReferenceStills(db, id);
  const nameOf = (entityId: string) => {
    const entity = [...parsed.characters, ...parsed.props].find((e) => e.id === entityId);
    return (entity?.name ?? entityId).split(/\s[—–]\s/)[0]!.trim();
  };
  const referencesFor = async (shots: Shot[]) => {
    const ids = referenceIdsFor(parsed, shots, (entityId) => Boolean(refStills[entityId]?.selected));
    const loaded = await Promise.all(
      ids.map(async (entityId) => ({ name: nameOf(entityId), img: await load(refStills[entityId]!.selected!) })),
    );
    return loaded.filter((r): r is { name: string; img: Image } => r.img !== null);
  };

  const anthropic = new Anthropic({ apiKey });
  const checks = [
    ...plan.scenes.map(async (scene) => {
      const location = parsed.locations.find((l) => l.id === scene[0]!.continuity.location_id)?.name
        ?? scene[0]!.continuity.location_id;
      return runCheck({
        anthropic, parsed, frameImage, shots: scene, system: SYSTEM_PROMPT,
        references: await referencesFor(scene),
        intro: `Scene location: ${location}\nAnalyse the following ${scene.length} shots for continuity violations:\n`,
      });
    }),
    ...plan.cuts.map(async (group) => {
      // In an intercut run the second frame of one cut is the first of the
      // next; each frame is sent once and the pairs are named in the text.
      const shots = group.flat().filter((s, i, list) => i === 0 || list[i - 1]!.shot_number !== s.shot_number);
      return runCheck({
        anthropic, parsed, frameImage, shots, system: CUT_PROMPT,
        references: await referencesFor(shots),
        intro: `The frames below are in viewing order. Check these cuts, each pair on its own: ${group
          .map(([a, b]) => `shot ${a.shot_number} → shot ${b.shot_number}`)
          .join('; ')}.\n`,
      });
    }),
  ];

  // One failed request must not lose the findings of the others — but it does
  // mean some cuts went unchecked, and the report has to say so.
  const settled = await Promise.allSettled(checks);
  const done = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  const failed = settled.length - done.length;
  for (const r of settled) {
    if (r.status === 'rejected') console.error('[check-continuity] check failed', r.reason);
  }
  if (done.length === 0) {
    return NextResponse.json(
      { error: 'The continuity check could not be run. Try again in a moment.', code: 'CHECK_FAILED' },
      { status: 502 },
    );
  }

  const allIssues = mergeIssues(done);
  const cutLabel = `${plan.cutCount} cut${plan.cutCount === 1 ? '' : 's'}`;
  const errors = allIssues.filter((i) => i.severity === 'error').length;
  const warnings = allIssues.length - errors;
  const partial = failed > 0 ? ` ${failed} of ${settled.length} checks could not be run, so some cuts are unchecked.` : '';
  const summary = (allIssues.length === 0
    ? `No continuity issues detected across ${cutLabel}.`
    : `${errors} error(s), ${warnings} warning(s) found across ${cutLabel}.`) + partial;

  const result: ContinuityCheckResult = {
    issues: allIssues,
    checked_shots: plan.frameCount,
    checked_cuts: plan.cutCount,
    ...(failed > 0 ? { failed_checks: failed } : {}),
    summary,
  };

  // Persist so restored sessions show the report instead of silently never
  // having checked. checked_at lets the client tell a stored report from none.
  await db.storyboard.update({
    where: { id },
    data: {
      continuity_report: { ...result, checked_at: new Date().toISOString() } as unknown as Prisma.InputJsonValue,
    },
  });

  return NextResponse.json(result);
}
