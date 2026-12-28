'use client';

import { displayText } from '@/src/lib/display-text';
import { scaleName } from '@/src/lib/scale-names';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal, Loader2, X, Check, AlertTriangle, ImageOff, Pin, RotateCcw } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { SHOT_VARIATION_GROUPS, VARIATION_SECTIONS, type VariationSection } from '@/src/lib/shot-variations';
import {
  castOf, castPromptGaps, cutNotes, findVariation, grammarAfterKeeping, movesCamera, sameCast,
  sameSizes, sizeableIn, sizesOf, SIZE_CHOICES,
  toggleVariation as nextSelection, type FrameCast, type FrameSizes,
} from '@/src/lib/frame-edit';
import type { FrameInputs } from '@/src/lib/frame-inputs';
import type { ShotKeyFrames } from '@/src/lib/frame-store';
import type { ParsedStoryboard } from '@/src/schema/storyboard';

type Shot = ParsedStoryboard['shots'][number];

/**
 * How many directions one render takes. Alternatives swap within a group, so
 * five is one each of size, angle, lens, light and expression: a full note
 * from a director, and about as much as the image model follows at once.
 */
const MAX_VARIATIONS = 5;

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
 * The left side is what the frame is: the picture, the prompt it was drawn
 * from, and the shots either side of it, because an edit to one frame is an
 * edit to two cuts. The right side is what to change: who and what is in the
 * frame, then the direction, one section at a time (camera, frame, light,
 * performance).
 *
 * The prompt is always on show and is never rewritten for the user. When a
 * change of cast leaves the words behind, the editor says so and leaves the
 * wording to them.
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
  const storedSizes = useMemo(() => sizesOf(shot), [shot]);
  const [sizes, setSizes] = useState<FrameSizes>(storedSizes);
  const [selected, setSelected] = useState<string[]>([]);
  const [prompt, setPrompt] = useState(shot.key_frame_prompt);
  const [section, setSection] = useState<VariationSection>('Camera');

  // Start from the board each time the editor opens.
  useEffect(() => {
    if (!open) return;
    setCast(current);
    setSizes(storedSizes);
    setSelected([]);
    setPrompt(shot.key_frame_prompt);
    setSection('Camera');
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
  // Only what is in the frame can be sized, so a nudge for something just
  // taken out goes with it.
  const sizeable = useMemo(() => sizeableIn(parsed, shot, cast), [parsed, shot, cast]);
  const wantedSizes = useMemo(
    () => Object.fromEntries(sizeable.flatMap(({ id }) => (sizes[id] ? [[id, sizes[id]]] : []))) as FrameSizes,
    [sizeable, sizes],
  );
  const sizesChanged = !sameSizes(wantedSizes, storedSizes);
  const boardChanged = castChanged || sizesChanged;
  const promptChanged = prompt.trim() !== shot.key_frame_prompt.trim();

  // What the shot list would say if the selected camera variations were kept,
  // and what that would do to the cuts on either side.
  const preview = useMemo(() => {
    const camera = selected.filter(movesCamera);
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
    setSelected((prev) => nextSelection(prev, id, MAX_VARIATIONS));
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
      // A change of cast or size is a change to the board, saved before the render so
      // the render — and every later one — uses it.
      if (boardChanged) {
        const saved = await saveBoard({
          ...(castChanged ? { cast } : {}),
          ...(sizesChanged ? { sizes: wantedSizes } : {}),
        });
        if (!saved) return;
      }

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

  // Where the cast menu and the words have come apart because of this edit.
  const gaps = useMemo(
    () => castPromptGaps(prompt, parsed, current, cast),
    [prompt, parsed, current, cast],
  );
  const list = (names: string[]) =>
    names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

  const summary = [
    ...(castChanged ? ['cast change'] : []),
    ...(sizesChanged ? ['size change'] : []),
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

            {/* The words the picture is drawn from */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label htmlFor={`prompt-${n}`} className="eyebrow">Prompt</label>
                {promptChanged && (
                  <button
                    type="button"
                    onClick={() => setPrompt(shot.key_frame_prompt)}
                    className="flex items-center gap-1 text-xs font-bold text-stone-500 hover:text-stone-950 transition-colors"
                    data-testid="prompt-reset"
                  >
                    <RotateCcw className="h-3 w-3" /> Undo edits
                  </button>
                )}
              </div>
              <textarea
                id={`prompt-${n}`}
                rows={6}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                data-testid="frame-prompt"
                className="w-full text-[13px] rounded-2xl border border-stone-200 bg-white px-3.5 py-3 resize-y focus:outline-none focus:border-stone-950 transition-colors text-stone-900 leading-relaxed"
              />
              {gaps.stillNamed.length > 0 && (
                <p className="mt-2 text-[13px] font-semibold text-amber-800 flex gap-1.5 animate-rise" data-testid="prompt-gap">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                  The prompt still mentions {list(gaps.stillNamed)}. Take {gaps.stillNamed.length === 1 ? 'that' : 'those'} out of the text too, or they may still appear.
                </p>
              )}
              {gaps.notNamed.length > 0 && (
                <p className="mt-2 text-[13px] font-semibold text-amber-800 flex gap-1.5 animate-rise" data-testid="prompt-gap">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-px" />
                  The prompt doesn&rsquo;t mention {list(gaps.notNamed)} yet. Add a line saying where they are and what they&rsquo;re doing.
                </p>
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

            <section data-testid="frame-sizes">
              <h3 className="text-base font-extrabold tracking-tight text-stone-950">How big things are</h3>
              <p className="text-[13px] text-stone-500 mb-3">Came out the wrong size? Nudge it.</p>
              <ul className="space-y-2">
                {sizeable.map(({ id, name }) => (
                  <li key={id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="min-w-0 flex-1 basis-28 truncate text-[13px] font-bold text-stone-900">{shortName(name)}</span>
                    <span
                      role="radiogroup"
                      aria-label={`Size of ${shortName(name)}`}
                      className="inline-flex rounded-full bg-stone-100 p-0.5"
                    >
                      {SIZE_CHOICES.map(({ step, label }) => {
                        const on = (sizes[id] ?? null) === step;
                        return (
                          <button
                            key={label}
                            type="button"
                            role="radio"
                            aria-checked={on}
                            onClick={() => setSizes((prev) => {
                              const next = { ...prev };
                              if (step) next[id] = step; else delete next[id];
                              return next;
                            })}
                            data-testid={`size-${id}-${step ?? 'as-written'}`}
                            className={`rounded-full px-2.5 py-1 text-xs font-bold transition-colors duration-200 ${
                              on ? 'bg-stone-950 text-white shadow-sm' : 'text-stone-600 hover:text-stone-950'
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </span>
                  </li>
                ))}
              </ul>
              {sizesChanged && (
                <p className="mt-3 text-[13px] font-semibold text-stone-700 animate-rise">
                  This sticks. Every later render of this frame keeps it.
                </p>
              )}
            </section>

            <section>
              <h3 className="text-base font-extrabold tracking-tight text-stone-950">Direct the shot</h3>
              <p className="text-[13px] text-stone-500 mb-3">
                Pick up to {MAX_VARIATIONS}. They shape this render only. Like the result? You can keep it.
              </p>
              <div className="inline-flex gap-1 rounded-full bg-stone-900/[0.06] p-1" role="tablist" aria-label="What to direct">
                {VARIATION_SECTIONS.map((name) => {
                  const chosen = selected.filter((id) =>
                    SHOT_VARIATION_GROUPS.some((g) => g.section === name && g.id === findVariation(id)?.group)).length;
                  const active = section === name;
                  return (
                    <button
                      key={name}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSection(name)}
                      data-testid={`direct-${name.toLowerCase()}`}
                      className={`flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[13px] font-bold transition-[background-color,color,box-shadow] duration-200 ${
                        active ? 'bg-white text-stone-950 shadow-sm' : 'text-stone-500 hover:text-stone-950'
                      }`}
                    >
                      {name}
                      {chosen > 0 && <span className="disc h-[18px] min-w-[18px] px-1 text-[10px] animate-pop">{chosen}</span>}
                    </button>
                  );
                })}
              </div>
            </section>

            {SHOT_VARIATION_GROUPS.filter((group) => group.section === section).map((group) => (
              <section key={group.id} className="animate-fade">
                <p className="eyebrow mb-2">{group.label}</p>
                <div className="flex flex-wrap gap-1.5">
                  {group.variations.map((v) => {
                    const active = selected.includes(v.id);
                    // A click on an alternative swaps, so it is never blocked by the limit.
                    const swaps = group.exclusive && selected.some((id) => findVariation(id)?.group === group.id);
                    const blocked = !active && !swaps && selected.length >= MAX_VARIATIONS;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        aria-pressed={active}
                        disabled={blocked}
                        title={v.prompt}
                        onClick={() => toggleVariation(v.id)}
                        data-testid={`variation-${v.id}`}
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
            {boardChanged ? 'Save and re-render' : 'Re-render'}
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
