import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { getReferenceStills, upsertReferenceStill } from '@/src/lib/frame-store';
import { carriedEntityIds } from '@/src/lib/bible-carry';

const RequestSchema = z.object({ from: z.string().uuid() });

/**
 * Copies approved reference stills from the board this one continues from.
 *
 * Only for entities both boards have under the same ID, and only where this
 * board has no approved still of its own — a still the user picked here is
 * never replaced. The image files are shared, not duplicated: both rows point
 * at the same blob.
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
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
  }
  const from = parsed.data.from;
  if (from === id) {
    return NextResponse.json({ error: 'A board cannot continue from itself' }, { status: 400 });
  }

  // The source must be the caller's too. Checked without assertStoryboardAccess
  // because that claims ownerless boards as a side effect, and reading a
  // board's stills is no reason to take ownership of it.
  const source = await db.storyboard.findUnique({
    where: { id: from },
    select: { user_id: true, parsed_json: true },
  });
  if (!source || (source.user_id !== auth.uid && auth.role !== 'ADMIN')) {
    return NextResponse.json({ error: 'Storyboard not found' }, { status: 404 });
  }

  const target = await db.storyboard.findUnique({ where: { id }, select: { parsed_json: true } });
  const shared = carriedEntityIds(source.parsed_json, target?.parsed_json);
  if (shared.length === 0) {
    return NextResponse.json({ copied: [], reference_stills: await getReferenceStills(db, id) });
  }

  const [theirs, ours] = await Promise.all([
    getReferenceStills(db, from),
    getReferenceStills(db, id),
  ]);

  const copied: string[] = [];
  for (const entityId of shared) {
    const still = theirs[entityId];
    if (!still?.selected) continue;
    if (ours[entityId]?.selected) continue;
    await upsertReferenceStill(db, id, entityId, {
      status: 'done',
      candidates: still.candidates,
      selected: still.selected,
      ...(still.made_in ? { made_in: still.made_in } : {}),
    });
    copied.push(entityId);
  }

  return NextResponse.json({ copied, reference_stills: await getReferenceStills(db, id) });
}
