import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { deriveTitle } from '@/src/lib/partial-markdown';
import {
  assembleBoard,
  extractShotBlocks,
  parseShotTable,
  splitPlan,
} from '@/src/lib/writing-plan';

/**
 * Joins the plan and the written shot groups into the finished board.
 *
 * The result is the skill's template in its usual order — plan, shot blocks,
 * audit — so the parser reads it exactly as it reads a board written in one
 * pass. If shots are missing the board stops before the first gap and the
 * response says which; the client decides whether to retry or accept it.
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const accessError = await assertStoryboardAccess(getDb(), id, auth);
  if (accessError) return accessError;

  const db = getDb();
  const [storyboard, groups] = await Promise.all([
    db.storyboard.findUnique({ where: { id }, select: { writing_plan: true, title: true } }),
    db.writingGroup.findMany({ where: { storyboard_id: id }, orderBy: { index: 'asc' } }),
  ]);
  if (!storyboard?.writing_plan) {
    return NextResponse.json(
      { error: 'This storyboard has no writing plan', code: 'NO_PLAN' },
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

  const blocks = new Map<number, string>();
  for (const group of groups) {
    const owned = new Set(group.shot_numbers);
    for (const [number, block] of extractShotBlocks(group.markdown)) {
      if (owned.has(number)) blocks.set(number, block);
    }
  }

  const split = splitPlan(storyboard.writing_plan);
  const board = assembleBoard({
    head: split.head,
    audit: split.audit,
    totalShots: shots.length,
    blocks,
  });

  if (board.shotsIncluded === 0) {
    return NextResponse.json(
      { error: 'No shots have been written yet', code: 'NO_SHOTS', missing: board.missing },
      { status: 409 },
    );
  }

  const title = deriveTitle(board.markdown) ?? storyboard.title;
  await db.storyboard.update({
    where: { id },
    data: { title, source_markdown: board.markdown, status: 'DRAFT' },
  });

  return NextResponse.json({
    id,
    title,
    markdown: board.markdown,
    shotsIncluded: board.shotsIncluded,
    totalShots: shots.length,
    missing: board.missing,
  });
}
