'use client';

import { displayText } from '@/src/lib/display-text';
import { scaleName } from '@/src/lib/scale-names';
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
      setError(data.error ?? 'Couldn’t save that. Try again.');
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
        setError(data.error ?? 'Couldn’t render that frame. Try again.');
        return;
      }
      onRendered((await res.json()) as RegenResult);
      setOpen(false);
    } catch {
      setError('Lost the connection. Try again.');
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
      setError('Lost the connection. Try again.');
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 animate-fade"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}
      data-testid="frame-editor"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Edit shot ${pad(n)}`}
        className="w-full max-w-5xl max-h-[92vh] rounded-3xl bg-white shadow-2xl flex flex-col overflow-hidden animate-pop"
      >
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-black/[0.06] flex-shrink-0">
          <div className="min-w-0 flex items-center gap-4">
            <span className="disc h-12 min-w-[3rem] px-3 text-lg" aria-hidden>{shot.shot_label ?? pad(n)}</span>
            <div className="min-w-0">
              <p className="text-lg font-extrabold tracking-tight text-stone-950 truncate">{displayText(shot.descriptor)}</p>
              <p className="text-xs font-bold text-stone-500">
                {scaleName(shot.grammar.scale)} · {shot.grammar.angle} · {shortName(location?.name ?? shot.continuity.location_id)}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            disabled={busy !== null}
            onClick={() => setOpen(false)}
            className="h-9 w-9 flex items-center justify-center rounded-full text-stone-500 hover:bg-stone-900/[0.06] hover:text-stone-950 transition-colors disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] flex-1 min-h-0">
          {/* ── The frame, and the cuts either side of it ── */}
          <div className="p-6 space-y-5 overflow-y-auto bg-[var(--paper-warm)] border-r border-black/[0.06]">
            <div className="relative rounded-2xl overflow-hidden bg-stone-200" style={{ aspectRatio: frameAspect }}>
              {frame?.url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={frame.url} src={frame.url} alt={`Shot ${pad(n)} as rendered`} className="h-full w-full object-cover animate-develop" />
              ) : (
                <div className="h-full w-full flex items-center justify-center text-sm font-bold text-stone-400">Not rendered yet</div>
              )}
              {busy === 'render' && (
                <div className="absolute inset-0 bg-white/75 backdrop-blur-sm flex items-center justify-center gap-2 text-sm font-bold text-stone-950 animate-fade">
                  <Loader2 className="h-4 w-4 animate-spin" /> Rendering
                </div>
              )}
            </div>

            {/* A variation that only exists in the picture */}
            {unkept.length > 0 && kept === null && (
              <div className="rounded-2xl bg-amber-100/80 p-4 space-y-3 animate-rise" data-testid="unkept-note">
                <p className="text-[13px] font-medium text-amber-950">
                  <strong>This render used {unkept.map((v) => v.label).join(' + ')}</strong> as a one-off.
                  The shot is still {scaleName(shot.grammar.scale)}, {shot.grammar.angle}, so the next plain re-render goes back to that.
                </p>
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => { void keep(); }} data-testid="keep-variation">
                  {busy === 'keep' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pin className="h-3.5 w-3.5" />}
                  Keep it as the shot
                </Button>
              </div>
            )}
            {kept !== null && (
              <div className="rounded-2xl bg-emerald-100/80 p-4 text-[13px] text-emerald-950 animate-pop" data-testid="kept-note">
                <p className="font-bold flex items-center gap-1.5"><Check className="h-3.5 w-3.5" strokeWidth={3.5} /> Saved to the board.</p>
                {kept.length > 0 && <p className="mt-1 font-medium">{kept.join(' · ')}</p>}
              </div>
            )}

            {/* The cut strip */}
            <div>
              <p className="eyebrow mb-2">The cut</p>
              <div className="grid grid-cols-3 gap-2.5">
                {neighbours.map((s, i) => (
                  <div key={i} className={i === 1 ? 'rounded-xl shadow-[0_0_0_3px_#0b0b0c]' : 'opacity-80'}>
                    {s ? (
                      <div className="rounded-xl overflow-hidden bg-stone-200">
                        <div style={{ aspectRatio: frameAspect }}>
                          {frames[String(s.shot_number)]?.url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={frames[String(s.shot_number)]!.url!} alt={`Shot ${pad(s.shot_number)}`} className="h-full w-full object-cover" />
                          ) : (
                            <div className="h-full w-full flex items-center justify-center text-[11px] font-bold text-stone-400">No frame yet</div>
                          )}
                        </div>
                        <p className="flex items-center gap-1.5 px-2 py-1.5 text-[11px] font-bold text-stone-700 bg-white">
                          <span className={`disc h-5 min-w-[1.25rem] px-1.5 text-[10px] ${i === 1 ? '' : 'disc-soft'}`}>{pad(s.shot_number)}</span>
                          <span className="truncate">{scaleName(s.grammar.scale)}</span>
                        </p>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-dashed border-stone-300 flex items-center justify-center text-[11px] font-bold text-stone-400" style={{ aspectRatio: frameAspect }}>
                        {i === 0 ? 'Start' : 'End'}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {preview.changes.length > 0 && (
                <p className="mt-3 text-[13px] font-medium text-stone-600">
                  Keep this and the shot becomes: <strong className="text-stone-950">{preview.changes.join(' · ')}</strong>
                </p>
              )}
              {preview.notes.map((note, i) => (
                <p key={i} className="mt-2 text-[13px] font-semibold text-amber-800 flex gap-1.5" data-testid="cut-note">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                  {note.text}
                </p>
              ))}
            </div>
          </div>

          {/* ── What to change ── */}
          <div className="p-6 space-y-6 overflow-y-auto">
            <section>
              <h3 className="text-base font-extrabold tracking-tight text-stone-950">Who&rsquo;s in the frame</h3>
              <p className="text-[13px] text-stone-500 mb-3">Tap to add or remove.</p>
              <div className="flex flex-wrap items-start gap-3">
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
                <p className="mt-3 text-[13px] font-semibold text-stone-700 animate-rise">
                  This sticks. Every later render of this frame keeps it.
                </p>
              )}
            </section>

            {SHOT_VARIATION_GROUPS.map((group, i) => (
              <section key={group.id}>
                {i === 0 && (
                  <>
                    <h3 className="text-base font-extrabold tracking-tight text-stone-950">Camera and look</h3>
                    <p className="text-[13px] text-stone-500 mb-4">
                      Pick up to {MAX_VARIATIONS}. They shape this render only. Like the result? You can keep it.
                    </p>
                  </>
                )}
                <p className="eyebrow mb-2">{group.label}</p>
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
                        className={`px-3.5 h-8 rounded-full text-[13px] font-semibold border transition-[background-color,border-color,color,transform] duration-200 ease-out active:scale-95 ${
                          active
                            ? 'bg-stone-950 text-white border-stone-950'
                            : blocked
                              ? 'bg-white text-stone-300 border-stone-100 cursor-not-allowed'
                              : 'bg-white text-stone-800 border-stone-200 hover:border-stone-950'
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
                className="flex items-center gap-1.5 text-base font-extrabold tracking-tight text-stone-950"
              >
                <ChevronDown className={`h-4 w-4 transition-transform duration-200 ${promptOpen ? '' : '-rotate-90'}`} />
                The description
                {promptChanged && <span className="text-xs font-bold text-amber-700">edited</span>}
              </button>
              {promptOpen && (
                <textarea
                  rows={7}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  aria-label="Key frame prompt"
                  className="mt-3 w-full text-[13px] rounded-2xl border border-stone-200 bg-white px-3.5 py-3 resize-y focus:outline-none focus:border-stone-950 transition-colors text-stone-900 leading-relaxed animate-rise"
                />
              )}
            </section>
          </div>
        </div>

        <div className="flex items-center gap-4 px-6 py-4 border-t border-black/[0.06] flex-shrink-0">
          <p className="flex-1 min-w-0 text-[13px] font-semibold text-stone-600 truncate">
            {error ? <span className="text-red-700">{error}</span>
              : summary.length > 0 ? <>Next render: <span className="text-stone-950">{summary.join(' · ')}</span></>
              : 'No changes yet. Re-render for a fresh take.'}
          </p>
          <Button disabled={busy !== null} onClick={() => { void render(true); }} data-testid="frame-render">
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
        className="h-8 w-8 p-0 flex items-center justify-center rounded-full bg-white/90 backdrop-blur shadow-sm hover:bg-white hover:scale-110 active:scale-95 transition-transform duration-200"
      >
        {busy === 'render' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-stone-900" />
        ) : (
          <SlidersHorizontal className="h-3.5 w-3.5 text-stone-900" />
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
        className={`relative block h-[76px] w-[76px] rounded-2xl overflow-hidden transition-[box-shadow,opacity,filter,transform] duration-300 ease-out ${
          on && !noStill && !fixed ? 'shadow-[0_0_0_3px_#0b0b0c]' : ''
        } ${on || fixed ? '' : 'opacity-50 grayscale hover:opacity-80 hover:grayscale-0'}`}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="h-full w-full bg-stone-100 flex flex-col items-center justify-center gap-0.5 text-stone-400">
            <ImageOff className="h-4 w-4" />
            <span className="text-[10px] font-bold leading-none">No still</span>
          </span>
        )}
        {on && !fixed && !noStill && (
          <span className="absolute top-1.5 right-1.5 h-5 w-5 rounded-full bg-stone-950 text-white flex items-center justify-center animate-pop">
            <Check className="h-3 w-3" strokeWidth={3.5} />
          </span>
        )}
      </span>
      <span className="mt-1.5 block w-[76px] truncate text-center text-xs font-bold text-stone-900">{name}</span>
      {caption && <span className="block w-[76px] text-center text-[11px] font-semibold text-stone-400">{caption}</span>}
    </>
  );

  if (fixed) return <span className="block">{body}</span>;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={`${name}: ${noStill ? 'no approved still' : on ? 'in this frame' : 'not in this frame'}`}
      title={noStill ? `Approve a still for ${name} in Elements to use it here.` : on ? `Take ${name} out of this frame` : `Add ${name} to this frame`}
      disabled={noStill}
      onClick={onToggle}
      data-testid={testId}
      data-on={on && !noStill}
      className="block rounded-2xl active:scale-95 transition-transform duration-200 disabled:cursor-not-allowed"
    >
      {body}
    </button>
  );
}
