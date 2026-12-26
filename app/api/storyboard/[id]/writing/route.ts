import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { getDb } from '@/src/lib/db';
import { requireSession, assertStoryboardAccess } from '@/src/lib/auth';
import { deriveTitle } from '@/src/lib/partial-markdown';
import {
  countShotBlocks,
  extractShotBlocks,
  parseShotTable,
  planGroups,
  splitPlan,
} from '@/src/lib/writing-plan';

/**
 * Where a two-pass board's writing stands: the plan and which shots each group
 * has written. This is what lets a closed tab pick the work back up instead of
 * starting the script again.
 */
export async function GET(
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
    return NextResponse.json({ plan: null });
  }

  const shots = parseShotTable(storyboard.writing_plan);
  const split = splitPlan(storyboard.writing_plan);

  return NextResponse.json({
    plan: storyboard.writing_plan,
    title: storyboard.title,
    head: split.head,
    totalShots: shots?.length ?? 0,
    groups: groups.map((group) => {
      const written = [...extractShotBlocks(group.markdown).keys()].filter((n) =>
        group.shot_numbers.includes(n),
      );
      return {
        index: group.index,
        shots: group.shot_numbers,
        written,
        markdown: group.markdown,
        status: group.status,
      };
    }),
  });
}

const PatchSchema = z.object({ plan: z.string().min(1) });

/**
 * Replaces the plan — the bible checkpoint.
 *
 * The plan is the single source the shot writers read, so correcting a
 * character here, before the shots exist, corrects every shot that will
 * mention them. Once shots have been written against a plan it is closed:
 * editing it then would leave blocks quoting a bible that no longer says that.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await requireSession();
  if (auth instanceof NextResponse) return auth;
  const accessError = await assertStoryboardAccess(getDb(), id, auth);
  if (accessError) return accessError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten() }, { status: 400 });
  }
  const plan = parsed.data.plan;

  const db = getDb();
  const [storyboard, groups] = await Promise.all([
    db.storyboard.findUnique({ where: { id }, select: { writing_plan: true } }),
    db.writingGroup.findMany({ where: { storyboard_id: id }, select: { markdown: true } }),
  ]);
  if (!storyboard?.writing_plan) {
    return NextResponse.json(
      { error: 'This storyboard has no writing plan to edit', code: 'NO_PLAN' },
      { status: 404 },
    );
  }
  if (groups.some((group) => group.markdown.trim().length > 0)) {
    return NextResponse.json(
      { error: 'Shots have already been written against this plan', code: 'PLAN_CLOSED' },
      { status: 409 },
    );
  }
  if (countShotBlocks(plan) > 0) {
    return NextResponse.json(
      { error: 'A plan cannot contain shot blocks', code: 'PLAN_HAS_SHOTS' },
      { status: 422 },
    );
  }

  const shots = parseShotTable(plan);
  if (!shots) {
    return NextResponse.json(
      {
        error: 'The shot list must number its shots from 01 with no gaps or repeats',
        code: 'PLAN_UNREADABLE',
      },
      { status: 422 },
    );
  }

  const split = splitPlan(plan);
  const planned = planGroups(shots);
  const title = deriveTitle(plan);

  await db.$transaction([
    db.writingGroup.deleteMany({ where: { storyboard_id: id } }),
    db.writingGroup.createMany({
      data: planned.map((group) => ({ storyboard_id: id, index: group.index, shot_numbers: group.shots })),
    }),
    db.storyboard.update({
      where: { id },
      data: { writing_plan: plan, source_markdown: split.head, ...(title ? { title } : {}) },
    }),
  ]);

  return NextResponse.json({ head: split.head, totalShots: shots.length, groups: planned, title });
}
