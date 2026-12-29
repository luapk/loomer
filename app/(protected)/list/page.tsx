import { getDb } from '@/src/lib/db';
import { titleParts } from '@/src/lib/title-parts';
import { getSession } from '@/src/lib/auth';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';
import { Badge } from '@/src/components/ui/badge';
import { Button } from '@/src/components/ui/button';
import Link from 'next/link';
import { FilmIcon, Plus, ExternalLink } from 'lucide-react';
import { StoryboardRowActions, StoryboardRenameButton } from './StoryboardRowActions';


const STATUS_LABELS: Record<string, { label: string; variant: 'default' | 'outline' | 'success' | 'warning' | 'error' }> = {
  DRAFT: { label: 'Draft', variant: 'outline' },
  PARSED: { label: 'Shot list ready', variant: 'default' },
  REFS_PENDING: { label: 'Casting', variant: 'warning' },
  REFS_APPROVED: { label: 'Cast approved', variant: 'warning' },
  SHOTS_GENERATING: { label: 'Rendering', variant: 'warning' },
  COMPLETE: { label: 'Done', variant: 'success' },
  FAILED: { label: 'Needs a retry', variant: 'error' },
};

export default async function ListPage() {
  const session = await getSession();
  if (!session) redirect('/login');

  const db = getDb();
  // Members see their own boards. Admins see everything, including orphan
  // boards created before accounts existed (user_id null).
  const storyboards = await db.storyboard.findMany({
    where: session.role === 'ADMIN'
      ? undefined
      : { OR: [{ user_id: session.uid }, { user_id: null }] },
    orderBy: { created_at: 'desc' },
    select: {
      id: true,
      title: true,
      status: true,
      created_at: true,
      shot_count: true,
    },
  });

  // One-time lazy backfill: rows parsed before shot_count existed. Fetches
  // parsed_json only for those rows, once — afterwards the list never pulls
  // the full parsed board again.
  const missing = storyboards.filter((sb) => sb.shot_count === null && sb.status !== 'DRAFT');
  if (missing.length > 0) {
    const rows = await db.storyboard.findMany({
      where: { id: { in: missing.map((sb) => sb.id) } },
      select: { id: true, parsed_json: true },
    });
    await Promise.all(rows.map(async (row) => {
      const parsed = row.parsed_json as Record<string, unknown> | null;
      const shots = parsed && Array.isArray(parsed['shots']) ? parsed['shots'] : null;
      if (shots === null) return;
      const sb = storyboards.find((s) => s.id === row.id);
      if (sb) sb.shot_count = shots.length;
      await db.storyboard.update({ where: { id: row.id }, data: { shot_count: shots.length } });
    }));
  }

  return (
    <div className="max-w-3xl mx-auto px-6 py-12 space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="display text-4xl sm:text-5xl text-stone-950 animate-rise">Projects</h1>
          <p className="mt-3"><span className="disc disc-soft h-7 px-3 text-xs">{storyboards.length} {storyboards.length === 1 ? 'board' : 'boards'}</span></p>
        </div>
        <div className="flex items-center gap-4">
          <Button asChild>
            <Link href="/">
              <Plus className="h-4 w-4" />
              New board
            </Link>
          </Button>
        </div>
      </div>

      {storyboards.length === 0 ? (
        <div className="glass rounded-panel p-12 text-center">
          <FilmIcon className="h-8 w-8 text-stone-300 mx-auto mb-3" />
          <p className="text-lg font-extrabold tracking-tight text-stone-950">No boards yet</p>
          <p className="text-sm text-stone-500 mt-1">Paste a script and you&rsquo;ll have one in minutes.</p>
          <Button asChild className="mt-4" variant="secondary">
            <Link href="/">Start your first board</Link>
          </Button>
        </div>
      ) : (
        <div className="space-y-3 stagger">
          {storyboards.map((sb) => {
            const statusInfo = STATUS_LABELS[sb.status] ?? { label: sb.status, variant: 'default' as const };
            const shotCount = sb.shot_count;

            const { name, line } = titleParts(sb.title);

            return (
              // On a phone the name gets the full width and the actions sit
              // beneath it; side by side they squeezed the name to a letter.
              <div key={sb.id} className="group glass lift rounded-panel p-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 min-w-0">
                    <h3 className="text-xl font-extrabold tracking-tight text-stone-950 truncate" title={sb.title}>{name}</h3>
                    <StoryboardRenameButton id={sb.id} title={sb.title} />
                  </div>
                  {line && <p className="text-[14px] font-medium text-stone-500 truncate">{line}</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <span className="num whitespace-nowrap text-[13px] font-semibold text-stone-500">
                      {sb.created_at.toLocaleDateString('en-GB', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </span>
                    {shotCount !== null && (
                      <span className="disc disc-soft num h-5 px-2 text-[11px]">
                        {shotCount} {shotCount === 1 ? 'shot' : 'shots'}
                      </span>
                    )}
                    <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <Button asChild size="sm" variant="secondary" className="flex-1 sm:flex-none">
                    <Link href={`/storyboard/${sb.id}`}>
                      <ExternalLink className="h-3 w-3" />
                      Open
                    </Link>
                  </Button>
                  <StoryboardRowActions id={sb.id} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
