'use client';

import { useMemo, useState } from 'react';
import { Loader2, Pencil, Check, X } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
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
}: {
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
      <div className="glass rounded-2xl p-5 space-y-3">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-stone-900">Check the bible before the shots are written</p>
            <p className="text-xs text-stone-500 mt-1 max-w-prose">
              Every shot quotes these descriptions word for word, and the reference stills are made from them.
              Fix anything wrong now and it is fixed everywhere.
            </p>
          </div>
          <div className="text-right flex-shrink-0">
            <p className="text-sm text-stone-900 tabular-nums">{shots.length} shots planned</p>
            <p className="text-xs text-stone-400">{entities.length} bible entries</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            size="sm"
            disabled={saving || editing !== null}
            onClick={() => onContinue(dirty ? draft : null)}
            data-testid="plan-continue"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {dirty ? 'Save changes and write the shots' : 'Write the shots'}
          </Button>
          <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <span className="text-xs text-stone-400">
            Writing the shots takes ≈ {formatRough(estimate)}.
          </span>
        </div>
        {editing !== null && (
          <p className="text-xs text-amber-700">Finish or cancel the entry you are editing first.</p>
        )}
      </div>

      {kinds.map((kind) => {
        const list = entities.filter((e) => e.kind === kind);
        if (list.length === 0) return null;
        return (
          <section key={kind} className="space-y-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-stone-400">{KIND_LABEL[kind]}</h3>
            <div className="grid gap-2 md:grid-cols-2">
              {list.map((entity) => {
                const isEditing = editing === entity.id;
                return (
                  <div key={entity.id} className="rounded-xl border border-stone-200 bg-white/70 p-3 space-y-2" data-entity={entity.id}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs text-stone-700">{entity.id}</span>
                      {isEditing ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Save ${entity.id}`}
                            className="h-6 w-6 flex items-center justify-center rounded-md text-green-700 hover:bg-green-50"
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
                            className="h-6 w-6 flex items-center justify-center rounded-md text-stone-400 hover:bg-stone-100"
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
                          className="h-6 w-6 flex items-center justify-center rounded-md text-stone-400 hover:bg-stone-100 hover:text-stone-700 disabled:opacity-40"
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
                        className="w-full rounded-lg border border-stone-300 bg-white p-2 text-xs font-mono text-stone-800 leading-relaxed focus:outline-none focus:ring-2 focus:ring-stone-400"
                        aria-label={`Description of ${entity.id}`}
                      />
                    ) : (
                      <p className="text-xs text-stone-600 whitespace-pre-wrap leading-relaxed line-clamp-[10]">
                        {entity.body}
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
          <h3 className="text-xs font-medium uppercase tracking-wide text-stone-400">Shot list</h3>
          <div className="rounded-xl border border-stone-200 bg-white/70 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-stone-400 text-left">
                <tr>
                  <th className="px-3 py-2 font-medium">#</th>
                  <th className="px-3 py-2 font-medium">Scale</th>
                  <th className="px-3 py-2 font-medium">Camera</th>
                  <th className="px-3 py-2 font-medium">Location</th>
                  <th className="px-3 py-2 font-medium">Function</th>
                </tr>
              </thead>
              <tbody>
                {shots.map((shot) => (
                  <tr key={shot.number} className="border-t border-stone-100 text-stone-600">
                    <td className="px-3 py-1.5 tabular-nums">{String(shot.number).padStart(2, '0')}</td>
                    <td className="px-3 py-1.5">{shot.scale}</td>
                    <td className="px-3 py-1.5">{shot.camera}</td>
                    <td className="px-3 py-1.5 font-mono">{shot.location}</td>
                    <td className="px-3 py-1.5">{shot.func}</td>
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
