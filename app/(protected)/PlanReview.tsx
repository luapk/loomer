'use client';

import { displayText } from '@/src/lib/display-text';
import { useMemo, useState } from 'react';
import { Loader2, Pencil, Check, X } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { shotsWritingCost } from '@/src/lib/board-cost';
import { planEntities, replaceEntityBody, type PlanEntityKind } from '@/src/lib/plan-entities';
import { parseShotTable } from '@/src/lib/writing-plan';
import { expectedSeconds, formatRough } from '@/src/lib/stage-timing';
import { WRITE_CONCURRENCY } from './write-shots';

const KIND_LABEL: Record<PlanEntityKind, string> = {
  character: 'Characters',
  location: 'Locations',
  prop: 'Props',
};

/**
 * The bible checkpoint.
 *
 * Shown between the plan and the shot blocks when the user has asked to check
 * the bible first. Every shot block quotes these descriptions word for word,
 * and the reference stills are generated from them, so this is the cheapest
 * moment a wrong detail will ever be to fix: one edit here, instead of thirty
 * prompts and a set of stills later.
 *
 * Edits go straight into the plan's text — the same text the shot writers are
 * given — so there is nothing to keep in sync.
 */
export function PlanReview({
  plan,
  saving,
  onContinue,
  onCancel,
  balance,
}: {
  /** Credits in hand, to price the shots against. Null hides the price (admins, or not known yet). */
  balance?: number | null;
  /** Pass 1's markdown. */
  plan: string;
  saving: boolean;
  /** Called with the plan as edited, or null if nothing changed. */
  onContinue: (editedPlan: string | null) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(plan);
  const [editing, setEditing] = useState<string | null>(null);
  const [buffer, setBuffer] = useState('');

  const entities = useMemo(() => planEntities(draft), [draft]);
  const shots = useMemo(() => parseShotTable(draft) ?? [], [draft]);
  const dirty = draft !== plan;

  const groupsEstimate = Math.ceil(Math.max(1, shots.length) / 6);
  const estimate = expectedSeconds('shots', {
    shots: shots.length,
    groups: groupsEstimate,
    concurrency: WRITE_CONCURRENCY,
  });

  const kinds: PlanEntityKind[] = ['character', 'location', 'prop'];

  return (
    <div className="space-y-5" data-testid="plan-review">
      <div className="glass rounded-3xl p-6 sm:p-7 space-y-5 animate-rise">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="display text-3xl text-stone-950">Meet your <span className="accent-serif">cast.</span></p>
            <p className="text-sm text-stone-600 mt-2 max-w-prose">
              Every shot and every still is built from these descriptions.
              Fix anything now and it&rsquo;s fixed everywhere.
            </p>
          </div>
          <div className="text-right flex-shrink-0">
            <p className="disc h-9 px-4 text-sm">{shots.length} shots planned</p>
            <p className="mt-1.5"><span className="disc disc-soft h-7 px-3 text-xs">{entities.length} in the cast</span></p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            disabled={saving || editing !== null}
            onClick={() => onContinue(dirty ? draft : null)}
            data-testid="plan-continue"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {dirty ? 'Save and write the shots' : 'Looks good, write the shots'}
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <span className="text-xs font-medium text-stone-500">
            About {formatRough(estimate)} from here.
          </span>
          {typeof balance === 'number' && shots.length > 0 && (
            <span
              className={`num text-xs font-medium ${balance < shotsWritingCost(shots.length) ? 'text-amber-800' : 'text-stone-500'}`}
              data-testid="plan-cost"
            >
              {shots.length} {shots.length === 1 ? 'shot' : 'shots'} to write:{' '}
              <span className="font-bold text-stone-950">{shotsWritingCost(shots.length)} {shotsWritingCost(shots.length) === 1 ? 'credit' : 'credits'}</span>.
              {' '}You have {balance}.
            </span>
          )}
        </div>
        {editing !== null && (
          <p className="text-xs text-amber-700">Save or discard the one you’re editing first.</p>
        )}
      </div>

      {kinds.map((kind) => {
        const list = entities.filter((e) => e.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} className="space-y-2">
            <h3 className="text-xl font-extrabold tracking-tight text-stone-950">{KIND_LABEL[kind]}</h3>
            <div className="grid gap-2 md:grid-cols-2">
              {list.map((entity) => {
                const isEditing = editing === entity.id;
                return (
                  <div key={entity.id} className="rounded-2xl border border-black/[0.07] bg-white p-3 space-y-2" data-entity={entity.id}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold text-stone-950">{entity.id}</span>
                      {isEditing ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Save ${entity.id}`}
                            className="h-6 w-6 flex items-center justify-center rounded-full text-emerald-700 hover:bg-emerald-50"
                            onClick={() => {
                              setDraft((d) => replaceEntityBody(d, entity.id, buffer));
                              setEditing(null);
                            }}
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Discard changes to ${entity.id}`}
                            className="h-6 w-6 flex items-center justify-center rounded-full text-stone-500 hover:bg-stone-900/[0.06]"
                            onClick={() => setEditing(null)}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Edit ${entity.id}`}
                          disabled={editing !== null || saving}
                          className="h-6 w-6 flex items-center justify-center rounded-full text-stone-500 hover:bg-stone-900/[0.06] hover:text-stone-700 disabled:opacity-40"
                          onClick={() => { setBuffer(entity.body); setEditing(entity.id); }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    {isEditing ? (
                      <textarea
                        value={buffer}
                        onChange={(e) => setBuffer(e.target.value)}
                        rows={Math.min(16, Math.max(5, buffer.split('\n').length + 1))}
                        className="w-full rounded-xl border border-stone-300 bg-white p-3 text-[13px] text-stone-900 leading-relaxed focus:outline-none focus:border-stone-950 transition-colors"
                        aria-label={`Description of ${entity.id}`}
                      />
                    ) : (
                      <p className="text-[13px] text-stone-700 whitespace-pre-wrap leading-relaxed line-clamp-[10]">
                        {displayText(entity.body)}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {shots.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-xl font-extrabold tracking-tight text-stone-950">The plan</h3>
          <div className="rounded-2xl border border-black/[0.07] bg-white overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-stone-500 text-left">
                <tr>
                  <th className="px-3 py-2 font-bold">Shot</th>
                  <th className="px-3 py-2 font-bold">Framing</th>
                  <th className="px-3 py-2 font-bold">Camera</th>
                  <th className="px-3 py-2 font-bold">Location</th>
                  <th className="px-3 py-2 font-bold">What it does</th>
                </tr>
              </thead>
              <tbody>
                {shots.map((shot) => (
                  <tr key={shot.number} className="border-t border-black/[0.06] text-stone-700">
                    <td className="px-3 py-2"><span className="disc disc-ring h-7 min-w-[1.75rem] px-1.5 text-[11px]">{String(shot.number).padStart(2, '0')}</span></td>
                    <td className="px-3 py-2">{shot.scale}</td>
                    <td className="px-3 py-2">{displayText(shot.camera)}</td>
                    <td className="px-3 py-2 font-mono">{shot.location}</td>
                    <td className="px-3 py-2">{displayText(shot.func)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
