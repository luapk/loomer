'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, Loader2, X, Check, AlertTriangle, ChevronDown, ImageOff, Pin } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { SHOT_VARIATION_GROUPS } from '@/src/lib/shot-variations';
import {
  castOf, cutNotes, findVariation, grammarAfterKeeping, sameCast, type FrameCast,
} from '@/src/lib/frame-edit';
import type { FrameInputs } from '@/src/lib/frame-inputs';
import type { ShotKeyFrames } from '@/src/lib/frame-store';
import type { ParsedStoryboard } from '@/src/schema/storyboard';

type Shot = ParsedStoryboard['shots'][number];

const MAX_VARIATIONS = 3;
/** Variation groups that move the camera, and so change the recorded grammar. */
const CAMERA_GROUPS = new Set(['framing', 'angle']);

/** What the regen route returns for a newly rendered frame. */
export interface RegenResult {
  url: string;
  history?: string[];
  keyFramePrompt?: string;
  /** What the frame was rendered from — see src/lib/frame-inputs.ts. */
  inputs?: FrameInputs;
  promptEdited?: boolean;
}

/** What the frame-edit route returns: the shot as the board now records it. */
export interface BoardChange {
  shot: Shot;
  excluded: string[];
  inputs: FrameInputs | null;
  promptEdited: boolean;
  changes: string[];
}

interface Props {
  storyboardId: string;
  shot: Shot;
  parsed: ParsedStoryboard;
  frames: ShotKeyFrames;
  /** The approved reference still for an entity, if it has one. */
  refUrl: (entityId: string) => string | null;
  /** CSS aspect-ratio of the board's frames. */
  frameAspect: string;
  onRendered: (result: RegenResult) => void;
  onBoardChange: (change: BoardChange) => void;
}

const shortName = (name: string) => (name.split(/\s[—–]\s/)[0] ?? name).trim();
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The editor for a rendered frame.
 *
 * Organised by what the user is changing, in the order they tend to reach for
 * it: who and what is in the frame, where the camera is, how it is lit, and
 * last the prompt text itself. The frame stays on screen throughout, with the
 * shots either side of it, because an edit to one frame is an edit to two
 * cuts.
 *
 * Cast and props are pictures rather than a list of IDs: the reference stills
 * are what the model is actually given, so the menu shows exactly what will
 * be attached — and makes it obvious when a character has no still to attach.
 */
export function FrameEditor({
  storyboardId, shot, parsed, frames, refUrl, frameAspect, onRendered, onBoardChange,
}: Props) {
  const n = shot.shot_number;
  const frame = frames[String(n)];
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'render' | 'keep' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<string[] | null>(null);

  const current = useMemo(
    () => castOf(parsed, shot, frame?.excluded ?? []),
    [parsed, shot, frame?.excluded],
  );
  const [cast, setCast] = useState<FrameCast>(current);
  const [selected, setSelected] = useState<string[]>([]);
  const [prompt, setPrompt] = useState(shot.key_frame_prompt);
  const [promptOpen, setPromptOpen] = useState(false);

  // Start from the board each time the editor opens.
  useEffect(() => {
    if (!open) return;
    setCast(current);
    setSelected([]);
    setPrompt(shot.key_frame_prompt);
    setPromptOpen(false);
    setError(null);
    setKept(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, busy]);

  const castChanged = !sameCast(cast, current);
  const promptChanged = prompt.trim() !== shot.key_frame_prompt.trim();

  // What the shot list would say if the selected camera variations were kept,
  // and what that would do to the cuts on either side.
  const preview = useMemo(() => {
    const camera = selected.filter((id) => CAMERA_GROUPS.has(findVariation(id)?.group ?? ''));
    const after = grammarAfterKeeping(shot.grammar, camera);
    const shots = parsed.shots.map((s) => (s.shot_number === n ? { ...s, grammar: after.grammar } : s));
    return { changes: after.changes, notes: cutNotes(shots, n) };
  }, [selected, shot.grammar, parsed.shots, n]);

  // Variations the picture on screen was rendered with but the board doesn't record.
  const unkept = (frame?.inputs?.noteIds ?? [])
    .map(findVariation)
    .filter((v): v is NonNullable<ReturnType<typeof findVariation>> => v !== null);

  const ordered = useMemo(() => [...parsed.shots].sort((a, b) => a.shot_number - b.shot_number), [parsed.shots]);
  const at = ordered.findIndex((s) => s.shot_number === n);
  const neighbours = [ordered[at - 1], shot, ordered[at + 1]];

  function toggleVariation(id: string) {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length >= MAX_VARIATIONS ? prev : [...prev, id],
    );
  }

  function toggleCast(kind: 'characters' | 'props', id: string) {
    setCast((prev) => {
      const has = prev[kind].includes(id);
      return { ...prev, [kind]: has ? prev[kind].filter((x) => x !== id) : [...prev[kind], id] };
    });
  }

  async function saveBoard(body: Record<string, unknown>): Promise<BoardChange | null> {
    const res = await fetch(`/api/storyboard/${storyboardId}/frame-edit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shotNumber: n, ...body }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? 'That change could not be saved.');
      return null;
    }
    const change = (await res.json()) as BoardChange;
    onBoardChange(change);
    return change;
  }

  async function render(withVariations: boolean) {
    setBusy('render');
    setError(null);
    try {
      // A change of cast is a change to the board, saved before the render so
      // the render — and every later one — uses it.
      if (castChanged && !(await saveBoard({ cast }))) return;

      const variations = withVariations
        ? selected.map((id) => findVariation(id)?.prompt).filter((p): p is string => Boolean(p))
        : [];
      const res = await fetch(`/api/storyboard/${storyboardId}/regen-shot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shotNumber: n,
          variations,
          overridePrompt: promptChanged ? prompt.trim() : undefined,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? 'The frame could not be rendered.');
        return;
      }
      onRendered((await res.json()) as RegenResult);
      setOpen(false);
    } catch {
      setError('Network error — please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function keep() {
    setBusy('keep');
    setError(null);
    try {
      const change = await saveBoard({ keep: unkept.map((v) => v.id) });
      if (change) setKept(change.changes);
    } catch {
      setError('Network error — please try again.');
    } finally {
      setBusy(null);
    }
  }

  const location = parsed.locations.find((l) => l.id === shot.continuity.location_id);
  const voiceFree = parsed.characters.filter((c) => castOf(parsed, {
    ...shot, continuity: { ...shot.continuity, characters: [c.id] },
  }).characters.length === 1);

  const summary = [
    ...(castChanged ? ['cast change'] : []),
    ...selected.map((id) => findVariation(id)?.label ?? id),
    ...(promptChanged ? ['edited prompt'] : []),
  ];

  const panel = open && (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}
      data-testid="frame-editor"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit shot ${pad(n)}`}
        className="w-full max-w-5xl max-h-[92vh] rounded-2xl bg-white shadow-2xl flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between gap-4 px-5 py-3 border-b border-stone-100 flex-shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-stone-900 truncate">
              Shot {shot.shot_label ?? pad(n)} — {shot.descriptor}
            </p>
            <p className="text-xs text-stone-400">
              {shot.grammar.scale} · {shot.grammar.angle} · {shortName(location?.name ?? shot.continuity.location_id)}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy !== null}
            onClick={() => setOpen(false)}
            className="h-8 w-8 flex items-center justify-center rounded-full text-stone-400 hover:bg-stone-100 hover:text-stone-700 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] flex-1 min-h-0">
          {/* ── The frame, and the cuts either side of it ── */}
          <div className="p-5 space-y-4 overflow-y-auto bg-stone-50/60 border-r border-stone-100">
            <div className="relative rounded-xl overflow-hidden bg-stone-200" style={{ aspectRatio: frameAspect }}>
              {frame?.url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={frame.url} alt={`Shot ${pad(n)} as rendered`} className="h-full w-full object-cover" />
              ) : (
                <div className="h-full w-full flex items-center justify-center text-xs text-stone-400">Not rendered yet</div>
              )}
              {busy === 'render' && (
                <div className="absolute inset-0 bg-white/70 flex items-center justify-center gap-2 text-sm text-stone-700">
                  <Loader2 className="h-4 w-4 animate-spin" /> Rendering…
                </div>
              )}
            </div>

            {/* A variation that only exists in the picture */}
            {unkept.length > 0 && kept === null && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-2" data-testid="unkept-note">
                <p className="text-xs text-amber-900">
                  <strong>This picture was rendered with {unkept.map((v) => v.label).join(' + ')}</strong>, as a one-off.
                  The shot list still records {shot.grammar.scale}, {shot.grammar.angle}, and the next plain re-render will go back to that.
                </p>
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => { void keep(); }} data-testid="keep-variation">
                  {busy === 'keep' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pin className="h-3.5 w-3.5" />}
                  Keep it — make this the shot
                </Button>
              </div>
            )}
            {kept !== null && (
              <div className="rounded-xl border border-green-200 bg-green-50/70 p-3 text-xs text-green-900" data-testid="kept-note">
                <p className="font-medium flex items-center gap-1.5"><Check className="h-3.5 w-3.5" /> Saved to the board.</p>
                {kept.length > 0 && <p className="mt-1">{kept.join(' · ')}</p>}
              </div>
            )}

            {/* The cut strip */}
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wide text-stone-400 mb-1.5">The cut</p>
              <div className="grid grid-cols-3 gap-2">
                {neighbours.map((s, i) => (
                  <div key={i} className={i === 1 ? 'ring-2 ring-stone-900 rounded-lg' : ''}>
                    {s ? (
                      <div className="rounded-lg overflow-hidden bg-stone-200">
                        <div style={{ aspectRatio: frameAspect }}>
                          {frames[String(s.shot_number)]?.url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={frames[String(s.shot_number)]!.url!} alt={`Shot ${pad(s.shot_number)}`} className="h-full w-full object-cover" />
                          ) : (
                            <div className="h-full w-full flex items-center justify-center text-[10px] text-stone-400">No frame</div>
                          )}
                        </div>
                        <p className="px-1.5 py-1 text-[10px] text-stone-600 bg-white truncate tabular-nums">
                          {pad(s.shot_number)} · {s.grammar.scale} · {s.grammar.angle}
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-dashed border-stone-200 flex items-center justify-center text-[10px] text-stone-300" style={{ aspectRatio: frameAspect }}>
                        {i === 0 ? 'Start of board' : 'End of board'}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {preview.changes.length > 0 && (
                <p className="mt-2 text-xs text-stone-500">
                  If you keep this render, the shot list becomes: {preview.changes.join(' · ')}
                </p>
              )}
              {preview.notes.map((note, i) => (
                <p key={i} className="mt-2 text-xs text-amber-800 flex gap-1.5" data-testid="cut-note">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                  {note.text}
                </p>
              ))}
            </div>
          </div>

          {/* ── What to change ── */}
          <div className="p-5 space-y-5 overflow-y-auto">
            <section>
              <h3 className="text-xs font-semibold text-stone-900">In this frame</h3>
              <p className="text-xs text-stone-400 mb-2.5">
                Each picture is the reference the model is given. Click to add or take out.
              </p>
              <div className="flex flex-wrap items-start gap-2.5">
                {location && (
                  <Tile name={shortName(location.name)} url={refUrl(location.id)} on fixed caption="Location" />
                )}
                {voiceFree.map((c) => (
                  <Tile
                    key={c.id}
                    name={shortName(c.name)}
                    url={refUrl(c.id)}
                    on={cast.characters.includes(c.id)}
                    onToggle={() => toggleCast('characters', c.id)}
                    testId={`cast-${c.id}`}
                  />
                ))}
                {parsed.props.map((p) => (
                  <Tile
                    key={p.id}
                    name={shortName(p.name)}
                    url={refUrl(p.id)}
                    on={cast.props.includes(p.id)}
                    onToggle={() => toggleCast('props', p.id)}
                    testId={`cast-${p.id}`}
                  />
                ))}
              </div>
              {castChanged && (
                <p className="mt-2 text-xs text-stone-500">
                  This changes the shot itself, so it holds for every later render of this frame.
                </p>
              )}
            </section>

            {SHOT_VARIATION_GROUPS.map((group, i) => (
              <section key={group.id}>
                {i === 0 && (
                  <>
                    <h3 className="text-xs font-semibold text-stone-900">Camera and look</h3>
                    <p className="text-xs text-stone-400 mb-2.5">
                      Up to {MAX_VARIATIONS}. These shape one render; if you like the result you can keep it.
                    </p>
                  </>
                )}
                <p className="text-[11px] font-medium text-stone-500 mb-1.5">{group.label}</p>
                <div className="flex flex-wrap gap-1.5">
                  {group.variations.map((v) => {
                    const active = selected.includes(v.id);
                    const blocked = !active && selected.length >= MAX_VARIATIONS;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        aria-pressed={active}
                        disabled={blocked}
                        title={v.prompt}
                        onClick={() => toggleVariation(v.id)}
                        className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                          active
                            ? 'bg-stone-900 text-white border-stone-900'
                            : blocked
                              ? 'bg-stone-50 text-stone-300 border-stone-200 cursor-not-allowed'
                              : 'bg-white text-stone-700 border-stone-200 hover:border-stone-400'
                        }`}
                      >
                        {v.label}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}

            <section>
              <button
                type="button"
                onClick={() => setPromptOpen((v) => !v)}
                aria-expanded={promptOpen}
                className="flex items-center gap-1.5 text-xs font-semibold text-stone-900"
              >
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${promptOpen ? '' : '-rotate-90'}`} />
                Prompt text
                {promptChanged && <span className="font-normal text-amber-700">· edited</span>}
              </button>
              {promptOpen && (
                <textarea
                  rows={7}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  aria-label="Key frame prompt"
                  className="mt-2 w-full text-xs rounded-lg border border-stone-200 bg-white px-2.5 py-2 resize-y focus:outline-none focus:ring-1 focus:ring-stone-400 text-stone-800 leading-relaxed"
                />
              )}
            </section>
          </div>
        </div>

        <div className="flex items-center gap-3 px-5 py-3 border-t border-stone-100 flex-shrink-0">
          <p className="flex-1 min-w-0 text-xs text-stone-500 truncate">
            {error ? <span className="text-red-600">{error}</span>
              : summary.length > 0 ? <>Re-render with: {summary.join(' · ')}</>
              : 'Nothing changed — re-rendering takes another pass at the same shot.'}
          </p>
          <Button size="sm" disabled={busy !== null} onClick={() => { void render(true); }} data-testid="frame-render">
            {busy === 'render' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {castChanged ? 'Save and re-render' : 'Re-render'}
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <button
        type="button"
        aria-label={`Edit shot ${pad(n)}`}
        title="Edit this frame"
        onClick={() => setOpen(true)}
        data-testid={`edit-frame-${n}`}
        className="h-7 w-7 p-0 flex items-center justify-center rounded-full bg-white/80 shadow-sm hover:bg-white transition-colors"
      >
        {busy === 'render' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-stone-600" />
        ) : (
          <SlidersHorizontal className="h-3.5 w-3.5 text-stone-600" />
        )}
      </button>
      {typeof document !== 'undefined' && panel && createPortal(panel, document.body)}
    </>
  );
}

/** One entity in the cast menu: its reference still, and whether it's in the frame. */
function Tile({
  name, url, on, fixed, caption, onToggle, testId,
}: {
  name: string;
  url: string | null;
  on: boolean;
  /** Shown for context; can't be toggled. */
  fixed?: boolean;
  caption?: string;
  onToggle?: () => void;
  testId?: string;
}) {
  // Without an approved still there is nothing to attach, so putting the
  // entity "in" the frame would change nothing. Say so instead of pretending.
  const noStill = !url;
  const body = (
    <>
      <span
        className={`relative block h-[68px] w-[68px] rounded-lg overflow-hidden border-2 transition-colors ${
          on && !noStill ? 'border-stone-900' : 'border-transparent'
        } ${on || fixed ? '' : 'opacity-45 grayscale'}`}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="h-full w-full bg-stone-100 flex flex-col items-center justify-center gap-0.5 text-stone-400">
            <ImageOff className="h-4 w-4" />
            <span className="text-[9px] leading-none">No still</span>
          </span>
        )}
        {on && !fixed && !noStill && (
          <span className="absolute top-1 right-1 h-4 w-4 rounded-full bg-stone-900 text-white flex items-center justify-center">
            <Check className="h-2.5 w-2.5" />
          </span>
        )}
      </span>
      <span className="mt-1 block w-[68px] truncate text-center text-[11px] text-stone-700">{name}</span>
      {caption && <span className="block w-[68px] text-center text-[9px] uppercase tracking-wide text-stone-400">{caption}</span>}
    </>
  );

  if (fixed) return <span className="block">{body}</span>;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${name}: ${noStill ? 'no approved still' : on ? 'in this frame' : 'not in this frame'}`}
      title={noStill ? `${name} has no approved still yet — approve one in Elements to use it here.` : on ? `Take ${name} out of this frame` : `Add ${name} to this frame`}
      disabled={noStill}
      onClick={onToggle}
      data-testid={testId}
      data-on={on && !noStill}
      className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 disabled:cursor-not-allowed"
    >
      {body}
    </button>
  );
}
