'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/src/components/ui/button';
import { Textarea } from '@/src/components/ui/textarea';
import { Badge } from '@/src/components/ui/badge';
import {
  Loader2, ChevronRight, AlertTriangle, CheckCircle2, RefreshCw,
  Camera, Paintbrush, Check, ImageIcon, Upload,
  Film, Download, ScanEye, Pencil, Bell, BellOff, X,
  ChevronLeft, ChevronRight as ChevronRightIcon, Plus, GripVertical, Trash2,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { CameraArrows } from './CameraArrows';
import { ExportMenu } from './ExportMenu';
import { InsertFrameDialog } from './InsertFrameDialog';
import { VoiceOverPanel, type VoiceOver } from './VoiceOverPanel';
import { EndCardPanel, type EndCard } from './EndCardPanel';
import { voiceOverLines } from '@/src/lib/voice-over';
import { trimToLastCompleteShot } from '@/src/lib/partial-markdown';
import { cssAspectRatio } from '@/src/lib/aspect-ratio';
import { computeFrameInputs, staleReasons, describeStaleReason, type StaleReason } from '@/src/lib/frame-inputs';
import type { ParsedStoryboard } from '@/src/schema/storyboard';
import { WaitCard } from './WaitCard';
import { GenerationProgress, StageCountdown, type ParseStats, type FanOut } from './GenerationProgress';
import { PlanReview } from './PlanReview';
import { writeShotGroups, WRITE_CONCURRENCY, type WritingPlanInfo, type WritingGroupInfo } from './write-shots';
import { composeLive } from '@/src/lib/writing-plan';

// Animatic carries canvas playback + MediaRecorder export (~600 lines) that
// most sessions never reach — load it only when the tab is opened.
const Animatic = dynamic(() => import('./Animatic').then((m) => m.Animatic), {
  loading: () => (
    <div className="flex items-center justify-center py-16 text-stone-400">
      <Loader2 className="h-5 w-5 animate-spin" />
    </div>
  ),
  ssr: false,
});

function toTitleCase(str: string): string {
  const minors = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'for', 'nor', 'on', 'at', 'to', 'by', 'in', 'of', 'up']);
  return str
    .toLowerCase()
    .replace(/[^\s-]+/g, (word, offset) =>
      offset === 0 || !minors.has(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word
    );
}
import type { ImageModel } from '@/app/api/google-models/route';
import type { ReferenceStills } from '@/src/lib/reference-stills';
import type { ShotKeyFrames } from '@/app/api/storyboard/[id]/generate-shots/route';
import type { ContinuityIssue, ContinuityCheckResult } from '@/app/api/storyboard/[id]/check-continuity/route';
import { FrameEditor, type BoardChange } from './FrameEditor';
import { cutNotes, type CutNote } from '@/src/lib/frame-edit';
import { masterFor, usesSceneMaster } from '@/src/lib/scene-master';
import { UPLOADED, describeStyleKey, refsOutOfStyle, styleKey, withMadeIn } from '@/src/lib/ref-style';

type RenderStyle = 'PHOTOREAL' | 'WATERCOLOUR_SKETCH' | 'STYLE_REF';

/**
 * Synthetic trailing shot used to play the end card in the animatic. The high
 * number keeps it last and out of the way of real shot numbers.
 */
const END_CARD_SHOT = {
  shot_number: 999999,
  descriptor: 'End card',
  grammar: { scale: 'WS' },
  continuity: { location_id: 'END-CARD' },
} as const;

/** A director's saved style — see /styles. */
type SavedStyle = { id: string; name: string; imageUrls: string[]; summary: string | null };
/**
 * What a frame keeps across a re-render: facts about the shot, not the picture.
 * Without this a board run dropped them from the page until the next reload.
 */
function carried(frame: ShotKeyFrames[string] | undefined): Pick<ShotKeyFrames[string], 'promptEdited' | 'excluded' | 'history'> {
  return {
    ...(frame?.promptEdited ? { promptEdited: true } : {}),
    ...(frame?.excluded?.length ? { excluded: frame.excluded } : {}),
    ...(frame?.history?.length ? { history: frame.history } : {}),
  };
}

type Tab = 'storyboard' | 'shots' | 'images' | 'boards' | 'animatic';

type State =
  | { phase: 'empty' }
  | { phase: 'generating'; markdown: string }
  | { phase: 'parsing'; id: string; title: string; markdown: string; charsGenerated: number }
  // The bible checkpoint: the plan is written, the shots are not.
  | { phase: 'reviewing_plan'; plan: string; info: WritingPlanInfo }
  // Some shot groups failed every retry. The user chooses: retry or accept.
  | { phase: 'writing_incomplete'; info: WritingPlanInfo; missing: number[] }
  | {
      phase: 'parsed' | 'generating_refs' | 'refs_done' | 'generating_shots' | 'shots_done';
      id: string;
      title: string;
      markdown: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      parsedJson: any;
      warnings: string[];
    }
  | { phase: 'error'; message: string };

export function StoryboardWorkspace({ initialStoryboardId }: { initialStoryboardId?: string }) {
  const [script, setScript] = useState('');
  const [state, setState] = useState<State>({ phase: 'empty' });

  const [renderStyle, setRenderStyle] = useState<RenderStyle>('PHOTOREAL');
  // Photoreal only: lay each scene's frames out against its wide shot.
  const [sceneMaster, setSceneMaster] = useState(false);
  // Reference URL → the look it was made in. Kept apart from refStills because
  // most updates to an entity's still replace the whole entry.
  const [refMadeIn, setRefMadeIn] = useState<Record<string, string>>({});
  const [restyling, setRestyling] = useState(false);
  const [imageModel, setImageModel] = useState<string>('gemini-2.5-flash-image');
  const [availableModels, setAvailableModels] = useState<ImageModel[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);

  // Reference stills — separate from main state so they survive phase transitions
  const [refStills, setRefStills] = useState<ReferenceStills>({});
  const [refsCurrentEntity, setRefsCurrentEntity] = useState<string | null>(null);

  // Shot key frames
  const [shotKeyFrames, setShotKeyFrames] = useState<ShotKeyFrames>({});
  const [shotsGenerating, setShotsGenerating] = useState(false);
  const refsInFlight = useRef(false);

  // Active SSE reader — stored so Cancel can abort it
  const activeReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const isCancelledRef = useRef(false);
  // Storyboard ID received from the server during generation (before done event)
  const pendingStoryboardIdRef = useRef<string | null>(null);

  // Two-pass writing. fanOut is set while shot groups are being written and
  // drives the progress readout; the refs hold what must not trigger renders.
  const [fanOut, setFanOut] = useState<FanOut | null>(null);
  const [planSaving, setPlanSaving] = useState(false);
  const writeCancelRef = useRef<(() => void) | null>(null);
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Remembered per browser: whether to stop at the bible before the shots.
  const [reviewBible, setReviewBible] = useState(false);
  useEffect(() => {
    try { setReviewBible(window.localStorage.getItem('loomer-review-bible') === '1'); } catch { /* private mode */ }
  }, []);
  // An earlier board whose bible (and approved stills) this one continues from.
  const [continueFrom, setContinueFrom] = useState('');
  const continueFromRef = useRef('');
  const [earlierBoards, setEarlierBoards] = useState<{ id: string; title: string; shot_count: number | null }[]>([]);
  // When the image stages began, for their countdowns.
  const [refsStartedAt, setRefsStartedAt] = useState(0);
  const [framesStartedAt, setFramesStartedAt] = useState(0);
  const [framesRunTotal, setFramesRunTotal] = useState(0);
  const [framesRunDone, setFramesRunDone] = useState(0);

  function cancelActive() {
    isCancelledRef.current = true;
    activeReaderRef.current?.cancel().catch(() => {});
    activeReaderRef.current = null;
    writeCancelRef.current?.();
    writeCancelRef.current = null;
    setFanOut(null);
    setState({ phase: 'empty' });
  }

  // Continuity check
  const [continuityIssues, setContinuityIssues] = useState<ContinuityIssue[]>([]);
  const [continuityChecking, setContinuityChecking] = useState(false);
  const [continuitySummary, setContinuitySummary] = useState<string | null>(null);
  const [continuityFixing, setContinuityFixing] = useState<Set<number>>(new Set());
  const continuityAutoCheckDone = useRef(false);
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  const [notifyWhenDone, setNotifyWhenDone] = useState(false);

  // Prompt sync from references
  const [syncingPrompts, setSyncingPrompts] = useState(false);
  const [syncLog, setSyncLog] = useState<string[]>([]);
  const [showSyncLog, setShowSyncLog] = useState(false);

  // Dev timing stats

  // VO line editing — shotNumber of the shot currently being edited, plus draft text
  const [editingVoShot, setEditingVoShot] = useState<number | null>(null);
  const [voEditText, setVoEditText] = useState('');

  // Title editing
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  // Re-parse confirmation
  const [confirmingReparse, setConfirmingReparse] = useState(false);

  // Camera movement arrows overlay (boards tab)
  const [showArrows, setShowArrows] = useState(false);
  // Manual frame insertion + drag reorder (boards tab)
  const [insertAt, setInsertAt] = useState<number | null>(null); // 1-based position
  const [pendingDelete, setPendingDelete] = useState<number | null>(null); // shot awaiting confirm
  // Real progress signal from the parser: how many extraction passes it
  // planned and how many have landed. Null until it reports its plan.
  const [parseStats, setParseStats] = useState<ParseStats>(null);
  const [stageStartedAt, setStageStartedAt] = useState<number>(() => Date.now());

  // Non-fatal notice shown above the tabs — out of credits, truncated board.
  // `action: 'billing'` adds the top-up link; plain notices omit it.
  const [notice, setNotice] = useState<{ message: string; action?: 'billing' } | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null); // 0-based
  const [dragOverZone, setDragOverZone] = useState<number | null>(null); // zone index

  // Shot version history — shotNumber → index of currently displayed history item
  // 0 = current (latest), 1 = previous, 2 = two renders ago, …
  const [shotHistoryIndex, setShotHistoryIndex] = useState<Record<string, number>>({});

  // Voice-over audio, keyed by shot in the panel; loaded with the board.
  const [voiceOvers, setVoiceOvers] = useState<VoiceOver[]>([]);
  const [savedVoice, setSavedVoice] = useState<string | null>(null);
  // The board's closing frame — flattened in the browser, stored as one image.
  const [endCard, setEndCard] = useState<EndCard | null>(null);

  // Saved director styles (see /styles) — the STYLE_REF options in the picker.
  const [savedStyles, setSavedStyles] = useState<SavedStyle[]>([]);
  const [styleId, setStyleId] = useState<string | null>(null);
  // Mood-film music track (animatic) — restored from DB, managed by Animatic.
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioTrimStart, setAudioTrimStart] = useState(0);

  const [activeTab, setActiveTab] = useState<Tab>('storyboard');


  const isLoaded =
    state.phase === 'parsed' ||
    state.phase === 'generating_refs' ||
    state.phase === 'refs_done' ||
    state.phase === 'generating_shots' ||
    state.phase === 'shots_done';

  useEffect(() => {
    if (!isLoaded) return;
    if (availableModels.length > 0) return;
    setModelsLoading(true);
    fetch('/api/google-models')
      .then((r) => r.json())
      .then((data: { models: ImageModel[] }) => {
        setAvailableModels(data.models ?? []);
        // Only set default model if none was loaded from DB yet
        setImageModel((prev) => prev || data.models?.[0]?.id || prev);
      })
      .catch(() => {})
      .finally(() => setModelsLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded]);

  // Saved styles for the picker carousel — fetched once per session.
  useEffect(() => {
    fetch('/api/styles')
      .then((r) => (r.ok ? r.json() : { styles: [] }))
      .then((data: { styles?: SavedStyle[] }) => setSavedStyles(data.styles ?? []))
      .catch(() => { /* picker falls back to the house styles */ });
  }, []);

  const searchParams = useSearchParams();

  // Open "How it works" modal when ?how=1 is in the URL
  useEffect(() => {
    if (searchParams.get('how') === '1') {
      setShowHowItWorks(true);
      // Strip the query without a React navigation (stays on the same route).
      window.history.replaceState(null, '', window.location.pathname);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hydrate from an existing storyboard record — either from the
  // /storyboard/[id] route param or a legacy ?sb={id} link.
  useEffect(() => {
    const sbId = initialStoryboardId ?? searchParams.get('sb');
    if (!sbId) return;
    // Upgrade legacy ?sb= links to the canonical deep-linkable route.
    // history.replaceState keeps component state intact (no remount).
    if (!initialStoryboardId) {
      window.history.replaceState(null, '', `/storyboard/${sbId}`);
    }

    fetch(`/api/storyboard/${sbId}`)
      .then((r) => r.ok ? r.json() : Promise.reject())
      .then((data: {
        id: string;
        title: string;
        source_markdown: string;
        parsed_json: unknown;
        status: string;
        render_style: RenderStyle;
        scene_master?: boolean;
        style_id: string | null;
        voice_overs?: VoiceOver[];
        vo_voice?: string | null;
        end_card?: EndCard | null;
        image_model: string | null;
        style_ref_url: string | null;
        audio_url: string | null;
        audio_trim_start: number | null;
        reference_stills: unknown;
        shot_key_frames: unknown;
        continuity_report: unknown;
      }) => {
        if (data.render_style) setRenderStyle(data.render_style);
        setSceneMaster(Boolean(data.scene_master));
        if (data.style_id) setStyleId(data.style_id);
        if (data.voice_overs) setVoiceOvers(data.voice_overs);
        if (data.vo_voice) setSavedVoice(data.vo_voice);
        setEndCard(data.end_card ?? null);
        if (data.audio_url) {
          setAudioUrl(data.audio_url);
          setAudioTrimStart(data.audio_trim_start ?? 0);
        }
        // Only restore the saved model if it's a known-good ID — stale records may
        // have the old non-existent 'gemini-2.0-flash-preview-image-generation' name.
        const KNOWN_IMAGE_MODELS = ['gemini-2.5-flash-image', 'gemini-3.1-flash-image-preview', 'gemini-3-pro-image-preview'];
        if (data.image_model && KNOWN_IMAGE_MODELS.includes(data.image_model)) {
          setImageModel(data.image_model);
        }

        const refStillsData = data.reference_stills as ReferenceStills | null;
        if (refStillsData) {
          // Normalize any entity left in 'generating' state (the previous session died).
          // Entities with candidates → done; entities with none → error.
          const normalized: ReferenceStills = {};
          for (const [eid, s] of Object.entries(refStillsData)) {
            if (s.status === 'generating') {
              normalized[eid] = s.candidates.length > 0
                ? { ...s, status: 'done' }
                : { ...s, status: 'error', error: 'Generation was interrupted. Click Redo to retry.' };
            } else {
              normalized[eid] = s;
            }
          }
          setRefStills(normalized);
        }

        const shotFramesData = data.shot_key_frames as ShotKeyFrames | null;
        if (shotFramesData) {
          // Normalize shots left in 'generating' by a killed server function —
          // they would otherwise show an infinite spinner with no escape.
          const normalizedFrames: ShotKeyFrames = {};
          for (const [key, frame] of Object.entries(shotFramesData)) {
            normalizedFrames[key] = frame.status === 'generating'
              ? { ...frame, status: 'error', error: 'Generation was interrupted — use the ↺ button to retry this shot.' }
              : frame;
          }
          setShotKeyFrames(normalizedFrames);
        }

        if (data.source_markdown) setScript(data.source_markdown);

        const hasParsed = !!data.parsed_json;
        const hasShots = shotFramesData && Object.keys(shotFramesData).length > 0;
        const hasApprovedRef = refStillsData &&
          Object.values(refStillsData).some((s) => s.selected !== null);

        if (hasShots) {
          setState({ phase: 'shots_done', id: data.id, title: data.title, markdown: data.source_markdown, parsedJson: data.parsed_json, warnings: [] });
          setActiveTab('boards');
          // Restore the persisted continuity report, or run the check once for
          // boards that finished while the tab was closed and were never checked.
          const report = data.continuity_report as (ContinuityCheckResult & { checked_at?: string }) | null;
          if (report) {
            setContinuityIssues(report.issues);
            setContinuitySummary(report.summary);
            continuityAutoCheckDone.current = true;
          } else {
            const doneFrames = Object.values(shotFramesData ?? {}).filter((f) => f.status === 'done').length;
            if (doneFrames >= 2 && !continuityAutoCheckDone.current) {
              continuityAutoCheckDone.current = true;
              void runContinuityCheck(data.id);
            }
          }
        } else if (hasApprovedRef || data.status === 'REFS_PENDING' || data.status === 'REFS_APPROVED') {
          setState({ phase: 'refs_done', id: data.id, title: data.title, markdown: data.source_markdown, parsedJson: data.parsed_json, warnings: [] });
          setActiveTab('images');
        } else if (hasParsed) {
          setState({ phase: 'parsed', id: data.id, title: data.title, markdown: data.source_markdown, parsedJson: data.parsed_json, warnings: [] });
          setActiveTab('storyboard');
        } else {
          // DRAFT or failed. If the board was planned and its shots were not
          // all written, carry on from where it stopped; otherwise pre-fill
          // the script so the user can retry.
          setState({ phase: 'empty' });
          void resumeWriting(data.id);
        }
      })
      .catch(() => {
        setState({ phase: 'error', message: 'Could not load storyboard.' });
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function approveRef(storyboardId: string, entityId: string, url: string) {
    setRefStills((prev) => ({
      ...prev,
      [entityId]: { ...prev[entityId]!, selected: url },
    }));
    await fetch(`/api/storyboard/${storyboardId}/approve-ref`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entityId, selectedUrl: url }),
    });
  }

  // ── Manual frame insertion + reorder ───────────────────────────────────────

  /** Re-pull parsed_json + frames after a server-side insert/reorder. */
  async function refreshBoard(storyboardId: string) {
    const r = await fetch(`/api/storyboard/${storyboardId}`);
    if (!r.ok) return;
    const data = await r.json() as { parsed_json: unknown; shot_key_frames: ShotKeyFrames | null };
    setState((prev) => ('parsedJson' in prev ? { ...prev, parsedJson: data.parsed_json } : prev));
    setShotKeyFrames(data.shot_key_frames ?? {});
    setShotHistoryIndex({});
  }

  /** After the server inserts the shot, refresh state and render the new frame. */
  async function handleInserted(storyboardId: string, shotNumber: number) {
    setInsertAt(null);
    await refreshBoard(storyboardId);
    const key = String(shotNumber);
    setShotKeyFrames((prev) => ({ ...prev, [key]: { status: 'generating', url: null } }));
    try {
      const res = await fetch(`/api/storyboard/${storyboardId}/regen-shot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shotNumber, variations: [] }),
      });
      if (res.ok) {
        const data = await res.json() as { url: string };
        setShotKeyFrames((prev) => ({ ...prev, [key]: { status: 'done', url: data.url } }));
      } else {
        const data = await res.json().catch(() => ({})) as { error?: string };
        setShotKeyFrames((prev) => ({ ...prev, [key]: { status: 'error', url: null, error: data.error ?? 'Render failed — use ↺ to retry' } }));
      }
    } catch {
      setShotKeyFrames((prev) => ({ ...prev, [key]: { status: 'error', url: null, error: 'Network error — use ↺ to retry' } }));
    }
  }

  /**
   * Adopt a prompt edit the server has already persisted, so the prompt shown
   * in the regenerate popover is the one that produced the frame on screen.
   */
  function updateShotPrompt(shotNumber: number, keyFramePrompt: string) {
    if (!('parsedJson' in state)) return;
    const shots =
      (state.parsedJson as { shots?: Record<string, unknown>[] } | null)?.shots ?? [];
    if (shots.length === 0) return;
    const next = shots.map((s) =>
      (s.shot_number as number) === shotNumber ? { ...s, key_frame_prompt: keyFramePrompt } : s,
    );
    setState({ ...state, parsedJson: { ...(state.parsedJson as object), shots: next } } as typeof state);
  }

  /** New candidates for an entity were rendered in the board's current look. */
  function adoptNewCandidates(entityId: string, candidates: string[]) {
    const known = new Set(refStills[entityId]?.candidates ?? []);
    const fresh = candidates.filter((url) => !known.has(url));
    setRefMadeIn((prev) => withMadeIn(prev, fresh, styleKey(renderStyle, styleId)));
  }

  /**
   * Re-render approved references that were made in a different look, keeping
   * the subject. The results arrive as new candidates to approve, so nothing
   * on the board changes until the user picks one.
   */
  async function restyleReferences(storyboardId: string, entityIds: string[]) {
    setRestyling(true);
    setNotice(null);
    // The route reads the look from the saved settings.
    await fetch(`/api/storyboard/${storyboardId}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ render_style: renderStyle, image_model: imageModel, style_id: styleId, scene_master: sceneMaster }),
    }).catch(() => null);
    let done = 0;
    let failure: string | null = null;
    for (const entityId of entityIds) {
      try {
        const res = await fetch(`/api/storyboard/${storyboardId}/regen-ref`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entityId, notes: '', restyle: true }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          failure = data.error ?? 'A reference could not be re-rendered.';
          // Out of credits stops the rest; anything else is one entity's problem.
          if (res.status === 402) break;
          continue;
        }
        const data = (await res.json()) as { candidates: string[] };
        adoptNewCandidates(entityId, data.candidates);
        setRefStills((prev) => ({
          ...prev,
          [entityId]: { status: 'done', candidates: data.candidates, selected: prev[entityId]?.selected ?? null },
        }));
        done += 1;
      } catch {
        failure = 'Network error while re-rendering references.';
      }
    }
    setRestyling(false);
    setNotice({
      message: done > 0
        ? `New versions of ${done} reference${done === 1 ? '' : 's'} are waiting on their cards. Approve the ones you want; the originals stay until you do.${failure ? ` ${failure}` : ''}`
        : failure ?? 'Nothing was re-rendered.',
    });
  }

  /** Adopt a change the frame editor saved to the board: cast, or a kept variation. */
  function applyBoardChange(change: BoardChange) {
    const shotNumber = change.shot.shot_number;
    setState((prev) => {
      if (!('parsedJson' in prev) || !prev.parsedJson) return prev;
      const shots = (prev.parsedJson as { shots?: { shot_number: number }[] }).shots ?? [];
      return {
        ...prev,
        parsedJson: {
          ...(prev.parsedJson as object),
          shots: shots.map((s) => (s.shot_number === shotNumber ? change.shot : s)),
        },
      } as typeof prev;
    });
    setShotKeyFrames((prev) => {
      const key = String(shotNumber);
      const before = prev[key] ?? { status: 'pending' as const, url: null };
      return {
        ...prev,
        [key]: {
          ...before,
          excluded: change.excluded,
          inputs: change.inputs ?? before.inputs ?? null,
          promptEdited: change.promptEdited || before.promptEdited,
        },
      };
    });
  }

  /** Remove a frame from the board, closing the gap. */
  async function deleteShot(storyboardId: string, shotNumber: number) {
    if (!('parsedJson' in state)) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shots = [...(state.parsedJson as any).shots];
    if (shots.length <= 1) return;
    setPendingDelete(null);

    // Optimistic: drop the shot, renumber, shift frames above it down one.
    const remaining = shots
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .filter((s: any) => (s.shot_number as number) !== shotNumber)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((s: any, i: number) => ({ ...s, shot_number: i + 1 }));
    const nextFrames: ShotKeyFrames = {};
    for (const [k, v] of Object.entries(shotKeyFrames)) {
      const num = Number(k);
      if (num === shotNumber) continue;
      nextFrames[String(num > shotNumber ? num - 1 : num)] = v;
    }
    setState({ ...state, parsedJson: { ...(state.parsedJson as object), shots: remaining } } as typeof state);
    setShotKeyFrames(nextFrames);
    setShotHistoryIndex({});
    // Issue shot numbers no longer line up once the board renumbers.
    setContinuityIssues([]);
    setContinuitySummary(null);

    const res = await fetch(
      `/api/storyboard/${storyboardId}/shots?shotNumber=${shotNumber}`,
      { method: 'DELETE' },
    );
    if (!res.ok) await refreshBoard(storyboardId); // resync on failure
  }

  /** Drop handler: move the dragged card so it lands at zone `zoneIdx`. */
  async function reorderShot(storyboardId: string, fromIdx: number, zoneIdx: number) {
    if (!('parsedJson' in state)) return;
    const toIdx = zoneIdx > fromIdx ? zoneIdx - 1 : zoneIdx;
    if (toIdx === fromIdx) return;

    // Optimistic local reorder — shots renumber sequentially, frames remap.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const shots = [...(state.parsedJson as any).shots];
    const [moved] = shots.splice(fromIdx, 1);
    shots.splice(toIdx, 0, moved);
    const mapping = new Map<number, number>();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    shots.forEach((s: any, i: number) => mapping.set(s.shot_number as number, i + 1));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const renumbered = shots.map((s: any, i: number) => ({ ...s, shot_number: i + 1 }));
    const nextFrames: ShotKeyFrames = {};
    for (const [k, v] of Object.entries(shotKeyFrames)) {
      nextFrames[String(mapping.get(Number(k)) ?? k)] = v;
    }
    setState({ ...state, parsedJson: { ...(state.parsedJson as object), shots: renumbered } } as typeof state);
    setShotKeyFrames(nextFrames);
    setShotHistoryIndex({});
    // Continuity issue shot numbers are stale after a reorder — clear them.
    setContinuityIssues([]);
    setContinuitySummary(null);

    const res = await fetch(`/api/storyboard/${storyboardId}/shots`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromIdx + 1, to: toIdx + 1 }),
    });
    if (!res.ok) await refreshBoard(storyboardId); // resync on failure
  }

  /**
   * True when the response was a credit refusal. Stores the message so the
   * banner can explain exactly how short the balance is.
   */
  async function handledInsufficientCredits(res: Response): Promise<boolean> {
    if (res.status !== 402) return false;
    const data = await res.json().catch(() => ({})) as { error?: string };
    setNotice({ message: data.error ?? 'Not enough credits to run this.', action: 'billing' });
    return true;
  }

  async function startGeneration(id: string, force = false) {
    if (refsInFlight.current) return;
    refsInFlight.current = true;
    setNotice(null);
    // Save settings, then start the SSE generation stream
    await fetch(`/api/storyboard/${id}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ render_style: renderStyle, image_model: imageModel, style_id: styleId, scene_master: sceneMaster }),
    });

    setRefsStartedAt(Date.now());
    setState((prev) =>
      prev.phase === 'parsed' || prev.phase === 'refs_done' || prev.phase === 'shots_done'
        ? { ...prev, phase: 'generating_refs' }
        : prev,
    );
    // Don't clear refStills here — keep existing stills visible while new ones generate.
    // Individual entities update to 'generating' as the SSE entity_start events arrive.
    setRefsCurrentEntity(null);
    setActiveTab('images');

    let res: Response;
    try {
      res = await fetch(`/api/storyboard/${id}/generate-refs${force ? '?force=true' : ''}`, { method: 'POST' });
    } catch {
      refsInFlight.current = false;
      setState((prev) =>
        prev.phase === 'generating_refs' ? { ...prev, phase: 'refs_done' } : prev,
      );
      return;
    }

    if (!res.body || !res.ok) {
      refsInFlight.current = false;
      await handledInsufficientCredits(res);
      setState((prev) =>
        prev.phase === 'generating_refs' ? { ...prev, phase: 'refs_done' } : prev,
      );
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(part.slice(6)) as Record<string, unknown>;
          } catch {
            continue;
          }

          if (payload['type'] === 'entity_start') {
            const entityId = payload['entityId'] as string;
            setRefsCurrentEntity(entityId);
            setRefStills((prev) => ({
              ...prev,
              // Preserve selected so hasAnyApproved stays true during generation.
              [entityId]: { status: 'generating', candidates: prev[entityId]?.candidates ?? [], selected: prev[entityId]?.selected ?? null },
            }));
          } else if (payload['type'] === 'entity_candidate') {
            // A single candidate arrived — show it immediately without waiting for all 4
            const entityId = payload['entityId'] as string;
            const url = payload['url'] as string;
            setRefMadeIn((prev) => withMadeIn(prev, [url], styleKey(renderStyle, styleId)));
            setRefStills((prev) => {
              const existing = prev[entityId] ?? { status: 'generating', candidates: [], selected: null };
              return {
                ...prev,
                [entityId]: { ...existing, candidates: [...existing.candidates, url] },
              };
            });
          } else if (payload['type'] === 'entity_done') {
            const entityId = payload['entityId'] as string;
            const candidates = payload['candidates'] as string[];
            setRefsCurrentEntity(null);
            setRefStills((prev) => ({
              ...prev,
              [entityId]: { status: 'done', candidates, selected: prev[entityId]?.selected ?? null },
            }));
          } else if (payload['type'] === 'entity_error') {
            const entityId = payload['entityId'] as string;
            const message = payload['message'] as string;
            setRefsCurrentEntity(null);
            setRefStills((prev) => ({
              ...prev,
              // Preserve selected so a failed candidate doesn't wipe an approved image.
              [entityId]: { status: 'error', candidates: prev[entityId]?.candidates ?? [], selected: prev[entityId]?.selected ?? null, error: message },
            }));
          } else if (payload['type'] === 'done') {
            setState((prev) =>
              prev.phase === 'generating_refs' ? { ...prev, phase: 'refs_done' } : prev,
            );
            if (notifyWhenDone) playChime();
          }
        }
      }
    } catch {
      // stream dropped — fall through to finally to reload from DB
    } finally {
      refsInFlight.current = false;
      // Reload reference_stills from DB — entity cards may still show "generating"
      // if the SSE stream closed before all entity_done events arrived (e.g. timeout).
      try {
        const check = await fetch(`/api/storyboard/${id}`);
        if (check.ok) {
          const data = await check.json() as { reference_stills?: ReferenceStills };
          if (data.reference_stills) {
            setRefStills(data.reference_stills);
          }
        }
      } catch { /* ignore */ }
      setState((prev) =>
        prev.phase === 'generating_refs' ? { ...prev, phase: 'refs_done' } : prev,
      );
    }
  }

  /**
   * Renders the board. With `onlyShots`, re-renders just those frames — used to
   * bring frames that have fallen behind the board back in line — and leaves
   * every other frame on screen untouched.
   */
  async function startShotGeneration(id: string, onlyShots?: number[]) {
    // Save settings first — generate-shots reads render_style/image_model from
    // the DB, so an unsaved toggle change would silently use the old style.
    await fetch(`/api/storyboard/${id}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ render_style: renderStyle, image_model: imageModel, style_id: styleId, scene_master: sceneMaster }),
    });

    // Auto-sync shot prompts from any reference that changed since the last
    // sync (newly approved, re-approved, or uploaded). The route short-circuits
    // when nothing is dirty, so this is free in the common case. Failure here
    // must never block board generation.
    if (Object.values(refStills).some((s) => s.selected)) {
      try { await syncPrompts(id, true); } catch { /* best-effort */ }
    }

    setState((prev) =>
      prev.phase === 'refs_done' || prev.phase === 'parsed' || prev.phase === 'shots_done'
        ? { ...prev, phase: 'generating_shots' }
        : prev,
    );
    setShotsGenerating(true);
    setFramesStartedAt(Date.now());
    setFramesRunDone(0);
    setFramesRunTotal(
      onlyShots?.length
        ?? ('parsedJson' in state ? ((state.parsedJson as { shots?: unknown[] } | null)?.shots?.length ?? 0) : 0),
    );
    if (onlyShots) {
      setShotKeyFrames((prev) => {
        const next = { ...prev };
        for (const sn of onlyShots) {
          const cur = prev[String(sn)];
          next[String(sn)] = {
            status: 'pending', url: null,
            history: cur?.url ? [cur.url, ...(cur.history ?? [])] : cur?.history,
            promptEdited: cur?.promptEdited,
          };
        }
        return next;
      });
    } else {
      setShotKeyFrames({});
    }
    setContinuityIssues([]);
    setContinuitySummary(null);
    continuityAutoCheckDone.current = false;
    setActiveTab('boards');

    let res: Response;
    try {
      const only = onlyShots && onlyShots.length > 0 ? `?shots=${onlyShots.join(',')}` : '';
      res = await fetch(`/api/storyboard/${id}/generate-shots${only}`, { method: 'POST' });
    } catch {
      setState((prev) => (prev.phase === 'generating_shots' ? { ...prev, phase: 'refs_done' } : prev));
      setShotsGenerating(false);
      return;
    }

    if (!res.body || !res.ok) {
      await handledInsufficientCredits(res);
      setState((prev) => (prev.phase === 'generating_shots' ? { ...prev, phase: 'refs_done' } : prev));
      setShotsGenerating(false);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          let payload: Record<string, unknown>;
          try { payload = JSON.parse(part.slice(6)) as Record<string, unknown>; } catch { continue; }

          if (payload['type'] === 'shot_start') {
            const n = String(payload['shotNumber'] as number);
            setShotKeyFrames((prev) => ({ ...prev, [n]: { ...carried(prev[n]), status: 'generating', url: null } }));
          } else if (payload['type'] === 'shot_done') {
            setFramesRunDone((d) => d + 1);
            const n = String(payload['shotNumber'] as number);
            const url = payload['url'] as string;
            const history = payload['history'] as string[] | undefined;
            const inputs = payload['inputs'] as ShotKeyFrames[string]['inputs'];
            setShotKeyFrames((prev) => ({
              ...prev,
              [n]: {
                ...carried(prev[n]),
                status: 'done', url,
                history: history ?? prev[n]?.history,
                inputs: inputs ?? null,
              },
            }));
          } else if (payload['type'] === 'shot_error') {
            const n = String(payload['shotNumber'] as number);
            const message = payload['message'] as string;
            setShotKeyFrames((prev) => ({ ...prev, [n]: { ...carried(prev[n]), status: 'error', url: null, error: message } }));
          } else if (payload['type'] === 'done') {
            setState((prev) => (prev.phase === 'generating_shots' ? { ...prev, phase: 'shots_done' } : prev));
            setShotsGenerating(false);
            if (notifyWhenDone) playChime();
          }
        }
      }
    } catch {
      // stream closed
    } finally {
      setState((prev) => (prev.phase === 'generating_shots' ? { ...prev, phase: 'shots_done' } : prev));
      setShotsGenerating(false);
    }
    // Auto continuity check — flags remaining issues after generation; no regen.
    if (!continuityAutoCheckDone.current) {
      continuityAutoCheckDone.current = true;
      await runContinuityCheck(id);
    }
  }

  async function runContinuityCheck(id: string) {
    setContinuityChecking(true);
    setContinuityIssues([]);
    setContinuitySummary(null);
    try {
      const res = await fetch(`/api/storyboard/${id}/check-continuity`, { method: 'POST' });
      if (!res.ok) return;
      const data = await res.json() as ContinuityCheckResult;
      setContinuityIssues(data.issues);
      setContinuitySummary(data.summary);
    } finally {
      setContinuityChecking(false);
    }
  }

  function playChime() {
    try {
      const ctx = new AudioContext();
      const times = [0, 0.18, 0.36];
      const freqs = [880, 1108, 1320];
      times.forEach((t, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.value = freqs[i]!;
        gain.gain.setValueAtTime(0, ctx.currentTime + t);
        gain.gain.linearRampToValueAtTime(0.18, ctx.currentTime + t + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.9);
        osc.start(ctx.currentTime + t);
        osc.stop(ctx.currentTime + t + 0.9);
      });
    } catch { /* AudioContext may be blocked */ }
  }

  // quiet=true keeps the sync log closed unless something actually changed —
  // used by the automatic pre-generation sync, where "already in sync" is the
  // common case and shouldn't produce UI noise.
  async function syncPrompts(id: string, quiet = false) {
    setSyncingPrompts(true);
    setSyncLog([]);
    if (!quiet) setShowSyncLog(true);
    try {
      const res = await fetch(`/api/storyboard/${id}/sync-prompts`, { method: 'POST' });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        setSyncLog([`Error: ${data.error ?? 'Failed'}`]);
        return;
      }
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(line.slice(6)) as Record<string, unknown>;
            if (event.type === 'entity_analysed') {
              if (quiet) setShowSyncLog(true); // something is actually changing — surface it
              setSyncLog((prev) => [
                ...prev,
                `Ref "${event.name as string}" → "${event.newAppearance as string}"`,
              ]);
            } else if (event.type === 'shot_updated') {
              setSyncLog((prev) => [
                ...prev,
                `Shot ${event.shotNumber as number} updated: ${event.descriptor as string}`,
              ]);
            } else if (event.type === 'shot_protected') {
              setSyncLog((prev) => [
                ...prev,
                `Shot ${event.shotNumber as number} left alone — its prompt was edited by hand`,
              ]);
            } else if (event.type === 'done') {
              const updated = event.updatedShots as number;
              const total = event.totalShots as number;
              setSyncLog((prev) => [
                ...prev,
                event.alreadyInSync
                  ? 'Prompts already in sync with approved references'
                  : `Done — ${updated} of ${total} shot prompts updated`,
              ]);
              // Refresh local parsedJson so the edit-prompt textarea shows the new text
              const check = await fetch(`/api/storyboard/${id}`);
              if (check.ok) {
                const data = (await check.json()) as { parsed_json: unknown };
                setState((prev) =>
                  'parsedJson' in prev ? { ...prev, parsedJson: data.parsed_json } : prev
                );
              }
            } else if (event.type === 'error') {
              setSyncLog((prev) => [...prev, `Error: ${event.message as string}`]);
            }
          } catch { /* skip malformed SSE line */ }
        }
      }
    } catch {
      setSyncLog((prev) => [...prev, 'Network error — please try again']);
    } finally {
      setSyncingPrompts(false);
    }
  }

  async function doParse(id: string, title: string, markdown: string) {
    setParseStats(null);
    setStageStartedAt(Date.now());
    setState({ phase: 'parsing', id, title, markdown, charsGenerated: 0 });

    let res: Response;
    try {
      res = await fetch(`/api/storyboard/${id}/parse`, { method: 'POST' });
    } catch {
      setState({ phase: 'error', message: 'Network error during parse.' });
      return;
    }

    if (!res.body) {
      setState({ phase: 'error', message: 'Server returned no response body during parse.' });
      return;
    }

    if (!res.ok) {
      let data: Record<string, unknown> = {};
      try { data = (await res.json()) as Record<string, unknown>; } catch { /* ignore */ }
      setState({
        phase: 'error',
        message: typeof data['error'] === 'string' ? data['error'] : 'Parse failed.',
      });
      return;
    }

    const reader = res.body.getReader();
    activeReaderRef.current = reader;
    isCancelledRef.current = false;
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          const payload = JSON.parse(part.slice(6)) as Record<string, unknown>;

          if (payload['type'] === 'progress') {
            const chars = payload['chars'] as number;
            setState((prev) =>
              prev.phase === 'parsing' ? { ...prev, charsGenerated: chars } : prev,
            );
          } else if (payload['type'] === 'plan') {
            setParseStats({
              shots: payload['shots'] as number,
              jobs: payload['jobs'] as number,
              done: 0,
            });
          } else if (payload['type'] === 'job_done') {
            setParseStats((prev) => (prev
              ? { ...prev, done: payload['done'] as number, jobs: payload['jobs'] as number }
              : { shots: 0, done: payload['done'] as number, jobs: payload['total'] as number }));
          } else if (payload['type'] === 'done') {
            setState({
              phase: 'parsed',
              id,
              title,
              markdown,
              parsedJson: payload['storyboard'],
              warnings: Array.isArray(payload['warnings'])
                ? (payload['warnings'] as string[])
                : [],
            });
            setActiveTab('storyboard');
            void importCarriedRefs(id);
            return;
          } else if (payload['type'] === 'error') {
            const base = (payload['message'] as string | undefined) ?? 'Parse failed.';
            const details = Array.isArray(payload['details'])
              ? (payload['details'] as string[])
              : [];
            setState({
              phase: 'error',
              message: details.length > 0
                ? `${base}\n\n${details.slice(0, 5).join('\n')}`
                : base,
            });
            return;
          }
        }
      }
    } catch {
      if (isCancelledRef.current) return;
      // Connection dropped — check if the parse already completed in the DB
      // before showing an error. This recovers from transient network blips
      // where the server finished but the SSE stream closed before the client
      // received the done event.
      try {
        const check = await fetch(`/api/storyboard/${id}`);
        if (check.ok) {
          const data = await check.json() as { status?: string; parsed_json?: unknown; title?: string };
          if (data.status === 'PARSED' && data.parsed_json) {
            setState({
              phase: 'parsed',
              id,
              title: typeof data.title === 'string' ? data.title : title,
              markdown,
              parsedJson: data.parsed_json,
              warnings: [],
            });
            setActiveTab('storyboard');
            return;
          }
        }
      } catch { /* ignore recovery errors, fall through to error state */ }
      setState({ phase: 'error', message: 'Lost connection during parse. Please try again.' });
      return;
    } finally {
      activeReaderRef.current = null;
    }
    // Stream closed without done/error event
    if (isCancelledRef.current) return;
    setState((prev) =>
      prev.phase === 'parsing'
        ? { phase: 'error', message: 'Parse timed out. Please try again.' }
        : prev,
    );
  }

  /** Copies approved stills from the board this one continues from. */
  async function importCarriedRefs(id: string) {
    const from = continueFromRef.current;
    if (!from) return;
    continueFromRef.current = '';
    try {
      const res = await fetch(`/api/storyboard/${id}/import-refs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from }),
      });
      if (!res.ok) return;
      const data = await res.json() as { copied: string[]; reference_stills: ReferenceStills };
      if (data.copied.length === 0) return;
      setRefStills(data.reference_stills);
      setState((prev) => (prev.phase === 'parsed' ? { ...prev, phase: 'refs_done' } : prev));
      setNotice({
        message: `Carried ${data.copied.length} approved reference still${data.copied.length === 1 ? '' : 's'} over from the earlier board, so the cast matches.`,
      });
    } catch { /* the board still works; its stills just need generating */ }
  }

  /**
   * Pass 2: writes the shot blocks, several groups at a time, then joins them
   * to the plan and hands the finished board to the parser.
   */
  async function writeShots(info: WritingPlanInfo) {
    isCancelledRef.current = false;
    pendingStoryboardIdRef.current = info.id;
    const texts: string[] = info.groups.map((g) => g.markdown ?? '');
    const settled = new Set<number>(
      info.groups.filter((g) => (g.written?.length ?? 0) >= g.shots.length).map((g) => g.index),
    );

    setState({ phase: 'generating', markdown: composeLive(info.head, texts) });
    setFanOut({ groups: info.groups.length, groupsDone: settled.size, concurrency: WRITE_CONCURRENCY });
    setActiveTab('storyboard');

    // The streams deliver text many times a second between them. Recompose
    // the live view a few times a second, not once per token.
    const refreshLive = () => {
      if (liveTimerRef.current) return;
      liveTimerRef.current = setTimeout(() => {
        liveTimerRef.current = null;
        setState((prev) =>
          prev.phase === 'generating' ? { phase: 'generating', markdown: composeLive(info.head, texts) } : prev,
        );
      }, 300);
    };

    const { missing } = await writeShotGroups({
      id: info.id,
      groups: info.groups,
      onText: (index, text) => {
        const slot = info.groups.findIndex((g) => g.index === index);
        if (slot !== -1) texts[slot] = text;
        refreshLive();
      },
      onGroupSettled: (index, written) => {
        const group = info.groups.find((g) => g.index === index);
        if (group && written.length >= group.shots.length) settled.add(index);
        setFanOut((prev) => (prev ? { ...prev, groupsDone: settled.size } : prev));
      },
      onConcurrency: (concurrency) => {
        setFanOut((prev) => (prev ? { ...prev, concurrency } : prev));
      },
      cancelled: () => isCancelledRef.current,
      registerCancel: (cancel) => { writeCancelRef.current = cancel; },
    });
    writeCancelRef.current = null;
    if (liveTimerRef.current) { clearTimeout(liveTimerRef.current); liveTimerRef.current = null; }
    if (isCancelledRef.current) return;

    if (missing.length > 0) {
      setFanOut(null);
      setState({ phase: 'writing_incomplete', info, missing });
      return;
    }
    await assembleAndParse(info);
  }

  /** Joins the plan and the written groups, then parses the result. */
  async function assembleAndParse(info: WritingPlanInfo) {
    let res: Response;
    try {
      res = await fetch(`/api/storyboard/${info.id}/assemble`, { method: 'POST' });
    } catch {
      setFanOut(null);
      setState({ phase: 'error', message: 'Network error while assembling the storyboard.' });
      return;
    }
    const data = await res.json().catch(() => ({})) as {
      markdown?: string; title?: string; missing?: number[]; shotsIncluded?: number; totalShots?: number; error?: string;
    };
    if (!res.ok || !data.markdown) {
      setFanOut(null);
      setState({ phase: 'error', message: data.error ?? 'The storyboard could not be assembled.' });
      return;
    }
    if (data.missing && data.missing.length > 0) {
      setNotice({
        message:
          `The board has ${data.shotsIncluded} of ${data.totalShots} planned shots: shot ${data.missing[0]} could not be written, ` +
          'and a board cannot have a gap in its numbering, so it stops there.',
      });
    }
    await doParse(info.id, data.title ?? info.title, data.markdown);
    setFanOut(null);
  }

  /**
   * Picks a two-pass board back up after its tab was closed mid-write. Does
   * nothing for a board that was never planned.
   */
  async function resumeWriting(id: string) {
    let data: {
      plan: string | null; title?: string; head?: string; totalShots?: number;
      groups?: (WritingGroupInfo & { status: string })[];
    };
    try {
      const res = await fetch(`/api/storyboard/${id}/writing`);
      if (!res.ok) return;
      data = await res.json() as typeof data;
    } catch {
      return;
    }
    if (!data.plan || !data.groups || data.groups.length === 0 || !data.totalShots) return;

    const info: WritingPlanInfo = {
      id,
      title: data.title ?? 'Untitled',
      head: data.head ?? '',
      totalShots: data.totalShots,
      groups: data.groups.map((g) => ({ index: g.index, shots: g.shots, markdown: g.markdown, written: g.written })),
    };
    const nothingWritten = info.groups.every((g) => (g.written?.length ?? 0) === 0);
    setStageStartedAt(Date.now());
    if (nothingWritten) {
      // Stopped at (or before) the checkpoint: show the plan rather than
      // spend the shots without being asked.
      setState({ phase: 'reviewing_plan', plan: data.plan, info });
      setActiveTab('storyboard');
      return;
    }
    setNotice({ message: 'This board was interrupted while its shots were being written. Picking up where it stopped.' });
    await writeShots(info);
  }

  /** Leaves the bible checkpoint: saves any edits, then writes the shots. */
  async function continueFromReview(info: WritingPlanInfo, editedPlan: string | null) {
    let next = info;
    if (editedPlan !== null) {
      setPlanSaving(true);
      try {
        const res = await fetch(`/api/storyboard/${info.id}/writing`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ plan: editedPlan }),
        });
        const data = await res.json().catch(() => ({})) as {
          head?: string; totalShots?: number; groups?: WritingGroupInfo[]; title?: string | null; error?: string;
        };
        if (!res.ok || !data.groups || !data.head || !data.totalShots) {
          setNotice({ message: data.error ?? 'The changes to the bible could not be saved.' });
          return;
        }
        next = { id: info.id, title: data.title ?? info.title, head: data.head, totalShots: data.totalShots, groups: data.groups };
      } catch {
        setNotice({ message: 'Network error — the changes to the bible were not saved.' });
        return;
      } finally {
        setPlanSaving(false);
      }
    }
    setStageStartedAt(Date.now());
    await writeShots(next);
  }

  async function generate() {
    if (!script.trim()) return;
    setState({ phase: 'generating', markdown: '' });
    setFanOut(null);
    setStageStartedAt(Date.now());
    setActiveTab('storyboard');
    continueFromRef.current = continueFrom;

    let res: Response;
    try {
      res = await fetch('/api/storyboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ script, ...(continueFrom ? { continueFrom } : {}) }),
      });
    } catch {
      setState({ phase: 'error', message: 'Network error — could not reach server.' });
      return;
    }

    if (!res.body) {
      setState({ phase: 'error', message: 'Server returned no response body.' });
      return;
    }

    if (!res.ok) {
      let data: Record<string, unknown> = {};
      try { data = (await res.json()) as Record<string, unknown>; } catch { /* ignore */ }
      setState({
        phase: 'error',
        message:
          typeof data['error'] === 'string'
            ? data['error']
            : 'Server error. Check that ANTHROPIC_API_KEY and DATABASE_URL are set in Vercel.',
      });
      return;
    }

    const reader = res.body.getReader();
    activeReaderRef.current = reader;
    isCancelledRef.current = false;
    pendingStoryboardIdRef.current = null;
    const decoder = new TextDecoder();
    let buffer = '';

    // Stall watchdog.
    //
    // The server heartbeats every 10s, so a full minute of total silence means
    // the function is gone — killed at its 800s ceiling, most likely — not that
    // the model is thinking. Without this we wait for the stream to close on
    // its own, which an intermediary can delay for a very long time; the user
    // watches a progress card with nothing behind it.
    //
    // Cancelling the reader drops us into the recovery path below, which is
    // where the partial board gets salvaged.
    const STALL_MS = 60_000;
    let lastBytesAt = Date.now();
    let stalled = false;
    const watchdog = setInterval(() => {
      if (Date.now() - lastBytesAt < STALL_MS) return;
      stalled = true;
      void reader.cancel().catch(() => undefined);
    }, 5000);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        // Any bytes at all — including a heartbeat comment — prove the
        // function is still alive.
        lastBytesAt = Date.now();

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          if (!part.startsWith('data: ')) continue;
          const payload = JSON.parse(part.slice(6)) as Record<string, unknown>;

          if (payload['type'] === 'init') {
            // Server sends the storyboard ID early so we can recover if connection drops.
            pendingStoryboardIdRef.current = payload['id'] as string;
            // Claim the canonical URL immediately so refresh restores this board.
            window.history.replaceState(null, '', `/storyboard/${payload['id'] as string}`);
          } else if (payload['type'] === 'chunk') {
            const text = payload['text'] as string;
            setState((prev) =>
              prev.phase === 'generating'
                ? { phase: 'generating', markdown: prev.markdown + text }
                : prev,
            );
          } else if (payload['type'] === 'warning') {
            // Non-fatal — the board still parses, but the user should know it
            // may be short. Reuses the credit banner slot.
            const message = payload['message'] as string | undefined;
            if (message) setNotice({ message });
          } else if (payload['type'] === 'reset') {
            // The plan couldn't be divided, so the server is writing the
            // board in one pass. What streamed so far is not part of it.
            setState((prev) => (prev.phase === 'generating' ? { phase: 'generating', markdown: '' } : prev));
          } else if (payload['type'] === 'plan') {
            // Pass 1 is done. The shots are written by separate requests.
            const info: WritingPlanInfo = {
              id: payload['id'] as string,
              title: payload['title'] as string,
              head: payload['head'] as string,
              totalShots: payload['totalShots'] as number,
              groups: payload['groups'] as WritingGroupInfo[],
            };
            clearInterval(watchdog);
            activeReaderRef.current = null;
            if (reviewBible) {
              // The full plan (with scene geography and audit) is what gets
              // edited; the event only carries the part that ships.
              let plan = info.head;
              try {
                const r = await fetch(`/api/storyboard/${info.id}/writing`);
                if (r.ok) plan = ((await r.json()) as { plan?: string }).plan ?? plan;
              } catch { /* fall back to the head */ }
              setState({ phase: 'reviewing_plan', plan, info });
              return;
            }
            await writeShots(info);
            return;
          } else if (payload['type'] === 'done') {
            const { id, title, markdown } = payload as {
              id: string; title: string; markdown: string; type: string;
            };
            await doParse(id, title, markdown);
            return;
          } else if (payload['type'] === 'error') {
            setState({
              phase: 'error',
              message: (payload['message'] as string | undefined) ?? 'Generation failed.',
            });
            return;
          }
        }
      }
    } catch {
      // A watchdog cancel lands here too — fall through to recovery rather
      // than reporting a dead connection on a board we may be able to save.
      if (isCancelledRef.current) return;
      if (!stalled) {
        setState({ phase: 'error', message: 'Lost connection to server mid-generation.' });
        return;
      }
    } finally {
      clearInterval(watchdog);
      activeReaderRef.current = null;
    }
    if (isCancelledRef.current) return;
    // Stream closed without a done/error event — either the server finished and
    // we missed the event (browser backgrounded on mobile), or the function was
    // killed mid-write. Both are recoverable now that the route persists as it
    // streams, so read back whatever landed.
    const sbId = pendingStoryboardIdRef.current;
    if (sbId) {
      // If the plan landed before the stream was lost, the shots can still be
      // written — nothing needs salvaging.
      try {
        const w = await fetch(`/api/storyboard/${sbId}/writing`);
        if (w.ok && ((await w.json()) as { plan: string | null }).plan) {
          await resumeWriting(sbId);
          return;
        }
      } catch { /* fall through to the single-pass salvage */ }
      try {
        const check = await fetch(`/api/storyboard/${sbId}`);
        if (check.ok) {
          const data = await check.json() as { status?: string; source_markdown?: string; title?: string };
          if (data.status === 'DRAFT' && data.source_markdown) {
            // A mid-stream snapshot usually ends inside a shot block. Parsing
            // that verbatim yields a final shot with no key frame prompt, so
            // cut back to the last whole one.
            const salvaged = trimToLastCompleteShot(data.source_markdown);
            if (salvaged.shotsKept > 0) {
              if (!salvaged.complete) {
                setNotice({
                  message:
                    `The writing stage was cut short — recovered ${salvaged.shotsKept} complete shot${salvaged.shotsKept === 1 ? '' : 's'}. ` +
                    'Parsing what survived. For the full board, split the script into shorter passes.',
                });
              }
              await doParse(sbId, data.title ?? 'Untitled', salvaged.markdown);
              return;
            }
          }
        }
      } catch { /* ignore recovery errors */ }
    }
    setState((prev) =>
      prev.phase === 'generating'
        ? {
            phase: 'error',
            message:
              'The connection was lost before the plan was written, so there is nothing to pick up from. Run the script again.',
          }
        : prev,
    );
  }

  // Boards whose cast a new script can continue from. Loaded only for the
  // empty form, which is the only place the choice is offered.
  useEffect(() => {
    if (state.phase !== 'empty') return;
    let live = true;
    fetch('/api/storyboard')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data: { boards?: { id: string; title: string; shot_count: number | null }[] }) => {
        if (live) setEarlierBoards(data.boards ?? []);
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [state.phase]);

  const isGenerating = state.phase === 'generating';
  const isParsing = state.phase === 'parsing';

  const approvedCount = Object.values(refStills).filter((s) => s.selected !== null).length;
  const totalEntities = Object.keys(refStills).length;
  const refsSettled = Object.values(refStills).filter((s) => s.status === 'done' || s.status === 'error').length;
  const shotsTotal = Object.keys(shotKeyFrames).length;
  const shotsDone = Object.values(shotKeyFrames).filter((s) => s.status === 'done').length;
  const hasAnyApproved = approvedCount > 0;

  // Frames that no longer match the board: a reference was replaced, the prompt
  // or grammar changed, or the style did. Recomputed as the user changes things,
  // so approving a different reference flags the frames that used the old one
  // straight away. Frames rendered before inputs were recorded are not judged.
  const parsedForStale = 'parsedJson' in state ? (state.parsedJson as ParsedStoryboard | null) : null;
  const staleByShot = useMemo(() => {
    const out: Record<string, StaleReason[]> = {};
    if (!parsedForStale?.shots) return out;
    // The wide shot a frame would be laid out against if rendered now.
    const masterUrlFor = (shotNumber: number): string | null => {
      if (!usesSceneMaster(renderStyle, sceneMaster)) return null;
      const master = masterFor(parsedForStale.shots, shotNumber);
      const masterFrame = master ? shotKeyFrames[String(master.shot_number)] : undefined;
      return masterFrame?.status === 'done' ? masterFrame.url : null;
    };
    for (const shot of parsedForStale.shots) {
      const frame = shotKeyFrames[String(shot.shot_number)];
      if (frame?.status !== 'done' || !frame.inputs) continue;
      try {
        const current = computeFrameInputs({
          parsed: parsedForStale,
          shot,
          renderStyle,
          styleKey: styleId,
          model: frame.inputs.model,
          // What the board leaves out now — not what this render left out —
          // so taking a prop out, or putting one back, flags the frame.
          excluded: frame.excluded ?? [],
          geography: masterUrlFor(shot.shot_number),
          refUrl: (entityId) => refStills[entityId]?.selected ?? null,
        });
        const reasons = staleReasons(frame.inputs, current);
        if (reasons.length > 0) out[String(shot.shot_number)] = reasons;
      } catch { /* a malformed legacy shot must not break the board */ }
    }
    return out;
  }, [parsedForStale, shotKeyFrames, refStills, renderStyle, styleId, sceneMaster]);
  // Whatever the server said each reference was made in.
  useEffect(() => {
    const found: Record<string, string> = {};
    for (const still of Object.values(refStills)) Object.assign(found, still?.made_in ?? {});
    if (Object.keys(found).length === 0) return;
    setRefMadeIn((prev) => (Object.entries(found).every(([url, key]) => prev[url] === key) ? prev : { ...prev, ...found }));
  }, [refStills]);
  // Approved references made in a different look from the one frames will be rendered in.
  const refsInOtherStyle = useMemo(
    () => refsOutOfStyle(
      Object.fromEntries(Object.entries(refStills).map(([entityId, still]) => [entityId, { selected: still.selected, made_in: refMadeIn }])),
      styleKey(renderStyle, styleId),
    ),
    [refStills, refMadeIn, renderStyle, styleId],
  );

  // Cuts the shot list itself says are worth a look. Cheap, and it is what
  // surfaces an edit to one frame that clashes with the frame next to it.
  const cutNotesByShot = useMemo(() => {
    const out: Record<string, CutNote[]> = {};
    if (!parsedForStale?.shots) return out;
    for (const shot of parsedForStale.shots) {
      try {
        const notes = cutNotes(parsedForStale.shots, shot.shot_number);
        if (notes.length > 0) out[String(shot.shot_number)] = notes;
      } catch { /* a malformed legacy shot must not break the board */ }
    }
    return out;
  }, [parsedForStale]);
  const staleShotNumbers = Object.keys(staleByShot).map(Number).sort((a, b) => a - b);
  const entityDisplayName = (entityId: string): string => {
    const all = [
      ...(parsedForStale?.characters ?? []),
      ...(parsedForStale?.locations ?? []),
      ...(parsedForStale?.props ?? []),
    ];
    const name = all.find((e) => e.id === entityId)?.name ?? entityId;
    return name.split(/\s[—–]\s/)[0]?.trim() ?? name;
  };

  // Which tabs have content yet
  const hasStoryboard = state.phase !== 'empty' && state.phase !== 'error';
  const hasShots = isLoaded;
  // Elements tab is enabled as soon as the storyboard is parsed — the user
  // needs to be able to click in and hit "Generate stills" even before any
  // refs exist. Previously this was locked to generating_refs/refs_done which
  // created a deadlock when the generation settings panel was tab-gated.
  const hasImages = isLoaded;
  const hasBoards = state.phase === 'generating_shots' || state.phase === 'shots_done' || Object.keys(shotKeyFrames).length > 0;

  // Completion state for green tick icons
  const storyboardComplete = isLoaded;
  const shotsComplete = isLoaded;
  const imagesComplete = totalEntities > 0 && approvedCount === totalEntities;
  const boardsComplete = state.phase === 'shots_done';

  // The board's declared frame shape. Frames are rendered on the nearest canvas
  // the model offers and shown cropped to the exact ratio.
  const boardAspect: string | null = 'parsedJson' in state
    ? ((state.parsedJson?.style_lock?.aspect_ratio as string | undefined) ?? null)
    : null;
  const frameAspect = cssAspectRatio(boardAspect);


  const tabDefs = [
    { id: 'storyboard' as Tab, label: 'Script Analysis', enabled: hasStoryboard, done: storyboardComplete },
    {
      id: 'shots' as Tab,
      label: isLoaded ? `Shot list (${(state as { parsedJson: { shots?: unknown[] } }).parsedJson?.shots?.length ?? 0})` : 'Shot list',
      enabled: hasShots,
      done: shotsComplete,
    },
    {
      id: 'images' as Tab,
      label: totalEntities > 0 ? `Elements ${approvedCount}/${totalEntities}` : 'Elements',
      enabled: hasImages,
      spinner: state.phase === 'generating_refs',
      done: imagesComplete,
    },
    {
      id: 'boards' as Tab,
      label: shotsTotal > 0 ? `Storyboard ${shotsDone}/${shotsTotal}` : 'Storyboard',
      enabled: hasBoards,
      spinner: shotsGenerating,
      done: boardsComplete,
    },
    {
      id: 'animatic' as Tab,
      label: 'Animatic',
      enabled: boardsComplete,
      done: false,
    },
  ];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          {'parsedJson' in state && state.parsedJson?.brand && (
            <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, fontWeight: 'bold', letterSpacing: '0.16em', textTransform: 'uppercase', fontVariant: 'small-caps', color: 'var(--ink)', marginBottom: 6 }}>
              {state.parsedJson.brand}
            </p>
          )}
          {/* Title — inline editable when a storyboard is loaded */}
          {editingTitle && 'id' in state ? (
            <input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onKeyDown={async (e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  setEditingTitle(false);
                }
              }}
              onBlur={async () => {
                const trimmed = titleDraft.trim();
                if (trimmed && trimmed !== ('title' in state ? state.title : '')) {
                  await fetch(`/api/storyboard/${state.id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ title: trimmed }),
                  });
                  setState((prev) => 'title' in prev ? { ...prev, title: trimmed } : prev);
                }
                setEditingTitle(false);
              }}
              className="display-serif bg-transparent border-0 border-b-2 border-stone-400 focus:outline-none focus:border-stone-700 w-full"
              style={{ fontSize: 40, lineHeight: 0.95, letterSpacing: '-0.02em', color: 'var(--ink)', padding: '0 0 2px 0' }}
            />
          ) : (
            <div className="group flex items-start gap-2">
              <h1 className="display-serif" style={{ fontSize: 40, lineHeight: 0.95, letterSpacing: '-0.02em', color: 'var(--ink)' }}>
                {isLoaded && 'title' in state ? toTitleCase(state.title)
                  : (isGenerating || isParsing) && 'title' in state && state.title ? toTitleCase(state.title)
                  : <em>Fine tune with film theory.</em>}
              </h1>
              {isLoaded && 'title' in state && (
                <button
                  type="button"
                  title="Rename project"
                  onClick={() => { setTitleDraft('title' in state ? state.title : ''); setEditingTitle(true); }}
                  className="opacity-0 group-hover:opacity-100 transition-opacity mt-1 p-1 rounded hover:bg-stone-100 text-stone-400 hover:text-stone-700 flex-shrink-0"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
          {state.phase === 'empty' && (
            <div className="mt-3" style={{ maxWidth: 480 }}>
              <p style={{ fontFamily: "'Newsreader', Georgia, serif", fontSize: 14, lineHeight: 1.5, color: 'var(--ink-dim)' }}>
                Paste a script, premise, or beat list — Loomer breaks it into shots, sources reference stills, and renders cinematic key frames ready for client delivery.
              </p>
            </div>
          )}
          {'id' in state && (
            <p style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 9, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ink-dim)', marginTop: 6 }}>ID: {state.id}</p>
          )}
        </div>
        {isLoaded && 'warnings' in state && (
          <div className="flex items-center gap-2 flex-shrink-0 pt-1">
            {state.warnings.length > 0 && (
              <button
                type="button"
                onClick={() => setActiveTab('storyboard')}
                title="View integrity warnings on Script Analysis tab"
              >
                <Badge variant="warning" className="cursor-pointer hover:opacity-80 transition-opacity">
                  {state.warnings.length} {state.warnings.length === 1 ? 'warning' : 'warnings'}
                </Badge>
              </button>
            )}
            <button
              onClick={() => { setState({ phase: 'empty' }); setScript(''); setRefStills({}); setShotKeyFrames({}); setActiveTab('storyboard'); }}
              style={{ background: '#111', color: '#fff', fontFamily: "'JetBrains Mono', monospace", fontSize: 9, letterSpacing: '0.16em', textTransform: 'uppercase', border: 'none', padding: '7px 14px', cursor: 'pointer' }}
            >
              +NEW
            </button>
          </div>
        )}
      </div>

      {/* ── Non-fatal notice ── */}
      {notice && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 flex items-start gap-3">
          <AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-amber-900">{notice.message}</p>
            {notice.action === 'billing' && (
              <a href="/billing" className="text-xs text-amber-800 underline hover:text-amber-950 mt-0.5 inline-block">
                Top up credits
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="flex-shrink-0 text-amber-600 hover:text-amber-900 transition-colors"
            title="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ── Tab bar — always visible ── */}
      {/* Scrolls on narrow screens: five monospace tabs are wider than a phone,
          and letting them widen the page pushes the whole layout off-screen. */}
      <div
        className="flex overflow-x-auto"
        style={{ borderBottom: '1px solid var(--ink)', scrollbarWidth: 'none' }}
      >
        {tabDefs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => tab.enabled && setActiveTab(tab.id)}
            aria-disabled={!tab.enabled}
            style={{
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: 10,
              letterSpacing: '0.16em',
              textTransform: 'uppercase',
              padding: '10px 16px',
              position: 'relative',
              userSelect: 'none',
              flexShrink: 0,
              whiteSpace: 'nowrap',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              transition: 'color 0.15s',
              color: !tab.enabled
                ? 'var(--ink-ghost)'
                : activeTab === tab.id
                  ? 'var(--ink)'
                  : 'var(--ink-low)',
              cursor: !tab.enabled ? 'not-allowed' : 'pointer',
              marginBottom: -1,
              background: 'none',
              border: 'none',
              borderBottom: activeTab === tab.id ? '2px solid var(--ink)' : '2px solid transparent',
            }}
          >
            {'spinner' in tab && tab.spinner ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : ('done' in tab && tab.done && activeTab !== tab.id) ? (
              <CheckCircle2 style={{ width: 11, height: 11, color: '#3a9a5c', flexShrink: 0 }} />
            ) : null}
            {tab.label}
          </button>
        ))}
      </div>

      {/* ── Settings panel — only when storyboard is loaded ── */}
      {isLoaded && 'parsedJson' in state && (activeTab === 'images' || activeTab === 'boards') && (
        <div className="glass rounded-2xl p-6 space-y-5">
          <div>
            <h3 className="font-semibold text-stone-900 text-sm">Generation settings</h3>
            <p className="text-xs text-stone-500 mt-0.5">
              Choose how reference stills and key frames will look.
            </p>
          </div>

          {/* Style picker — house looks plus the director's saved styles */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-stone-600">Visual style</p>
              <a href="/styles" className="text-xs text-stone-400 hover:text-stone-700 transition-colors">
                Manage styles
              </a>
            </div>
            {/* Horizontal carousel: two house styles, then up to five saved ones. */}
            <div className="flex gap-3 overflow-x-auto pb-1 -mx-1 px-1">
              {([
                { value: 'PHOTOREAL' as const, icon: Camera, label: 'Photoreal', description: 'Matches your DP & film stock' },
                { value: 'WATERCOLOUR_SKETCH' as const, icon: Paintbrush, label: 'Watercolour sketch', description: 'Pencil lines, muted wash' },
              ] as const).map(({ value, icon: Icon, label, description }) => {
                const active = renderStyle === value;
                return (
                  <button
                    key={value}
                    onClick={() => { setRenderStyle(value); setStyleId(null); }}
                    disabled={state.phase === 'generating_refs'}
                    className={`w-44 flex-shrink-0 rounded-xl border p-4 text-left transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                      active ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-200 hover:border-stone-300 bg-white'
                    }`}
                  >
                    <Icon className={`h-4 w-4 mb-2 ${active ? 'text-white' : 'text-stone-500'}`} />
                    <p className={`text-xs font-medium ${active ? 'text-white' : 'text-stone-900'}`}>{label}</p>
                    <p className={`text-xs mt-0.5 ${active ? 'text-stone-300' : 'text-stone-400'}`}>{description}</p>
                  </button>
                );
              })}

              {savedStyles.map((style) => {
                const active = renderStyle === 'STYLE_REF' && styleId === style.id;
                return (
                  <button
                    key={style.id}
                    onClick={() => { setRenderStyle('STYLE_REF'); setStyleId(style.id); }}
                    disabled={state.phase === 'generating_refs'}
                    className={`w-44 flex-shrink-0 rounded-xl border p-4 text-left transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                      active ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-200 hover:border-stone-300 bg-white'
                    }`}
                  >
                    {/* Thumbnail strip — the style read at a glance. */}
                    <div className="flex gap-1 mb-2">
                      {style.imageUrls.slice(0, 4).map((url: string) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          key={url}
                          src={url}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          className="h-8 w-8 rounded object-cover"
                        />
                      ))}
                    </div>
                    <p className={`text-xs font-medium truncate ${active ? 'text-white' : 'text-stone-900'}`}>{style.name}</p>
                    <p
                      className={`text-xs mt-0.5 line-clamp-2 ${active ? 'text-stone-300' : 'text-stone-400'}`}
                      title={style.summary ?? undefined}
                    >
                      {style.summary
                        ?? `${style.imageUrls.length} reference${style.imageUrls.length === 1 ? '' : 's'}`}
                    </p>
                  </button>
                );
              })}

              {savedStyles.length === 0 && (
                <a
                  href="/styles"
                  className="w-44 flex-shrink-0 rounded-xl border border-dashed border-stone-300 p-4 flex flex-col items-center justify-center gap-2 text-stone-400 hover:border-stone-400 hover:text-stone-600 transition-colors"
                >
                  <Upload className="h-4 w-4" />
                  <span className="text-xs text-center">Save a style</span>
                </a>
              )}
            </div>
          </div>

          {/* Model picker */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-stone-600">Image model</p>
            {modelsLoading ? (
              <div className="flex items-center gap-2 text-xs text-stone-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                Checking available models…
              </div>
            ) : (
              <div className="relative">
                <select
                  value={imageModel}
                  onChange={(e) => setImageModel(e.target.value)}
                  disabled={state.phase === 'generating_refs'}
                  className="w-full appearance-none rounded-lg border border-stone-200 bg-white px-3 py-2 pr-8 text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-900/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label} — {m.description}
                    </option>
                  ))}
                </select>
                <svg className="pointer-events-none absolute right-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-stone-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
              </div>
            )}
          </div>

          {/* Action row */}
          <div className="flex items-center justify-between pt-1 flex-wrap gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setNotifyWhenDone((v) => !v)}
                title={notifyWhenDone ? 'Notifications on — click to disable' : 'Notify me when done'}
                className={`h-8 w-8 flex items-center justify-center rounded-lg border transition-colors ${
                  notifyWhenDone
                    ? 'border-stone-900 bg-stone-900 text-white'
                    : 'border-stone-200 bg-white text-stone-400 hover:border-stone-400 hover:text-stone-700'
                }`}
              >
                {notifyWhenDone ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
              </button>
              {/* Check continuity — icon button, only once boards exist */}
              {hasBoards && (
                <button
                  type="button"
                  onClick={() => { if ('id' in state) void runContinuityCheck(state.id); }}
                  disabled={continuityChecking}
                  title={continuityChecking ? 'Checking continuity…' : 'Check continuity'}
                  className="h-8 w-8 flex items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-400 hover:border-stone-400 hover:text-stone-700 transition-colors disabled:opacity-50"
                >
                  {continuityChecking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanEye className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {/* Ref generation */}
              {state.phase === 'generating_refs' ? (
                <div className="flex items-center gap-2 text-xs text-stone-500">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Generating stills
                  {totalEntities > 0 && refsStartedAt > 0 && (
                    <StageCountdown stage="refs" done={refsSettled} total={totalEntities} startedAt={refsStartedAt} />
                  )}
                  {refsCurrentEntity && <span className="font-mono text-stone-400">{refsCurrentEntity}</span>}
                </div>
              ) : (
                <Button
                  onClick={() => {
                    const isRedo = state.phase === 'refs_done' || state.phase === 'generating_shots' || state.phase === 'shots_done';
                    void startGeneration(state.id, isRedo);
                  }}
                  disabled={modelsLoading || shotsGenerating}
                  variant="secondary"
                  size="sm"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  {state.phase === 'refs_done' || state.phase === 'generating_shots' || state.phase === 'shots_done'
                    ? 'Redo stills' : 'Generate stills'}
                </Button>
              )}

              {/* Scene master — photoreal only, and off unless asked for */}
              {renderStyle === 'PHOTOREAL' && hasAnyApproved && !shotsGenerating
                && (state.phase === 'refs_done' || state.phase === 'shots_done') && (
                <label
                  className="flex items-start gap-2 text-xs text-stone-600 max-w-md cursor-pointer"
                  title="Each scene's widest shot is rendered first and shown to the model when it renders the scene's other frames, so the room stays laid out the same way. Scenes with no wide shot are unaffected."
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={sceneMaster}
                    onChange={(e) => setSceneMaster(e.target.checked)}
                    data-testid="scene-master-toggle"
                  />
                  <span>
                    Hold each scene&rsquo;s layout to its wide shot
                    <span className="block text-stone-400">
                      Experimental. Applies to frames rendered from now on; try it on one scene before a whole board.
                    </span>
                  </span>
                </label>
              )}

              {/* Generate boards — only once some refs are approved */}
              {(state.phase === 'refs_done' || state.phase === 'shots_done' || state.phase === 'generating_shots') && hasAnyApproved && (
                shotsGenerating ? (
                  <div className="flex items-center gap-2 text-xs text-stone-500">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Generating boards
                    {framesRunTotal > 0 && framesStartedAt > 0 && (
                      <StageCountdown stage="frames" done={framesRunDone} total={framesRunTotal} startedAt={framesStartedAt} />
                    )}
                  </div>
                ) : (
                  <Button
                    onClick={() => { void startShotGeneration(state.id); }}
                    disabled={modelsLoading}
                    variant={Object.keys(shotKeyFrames).length > 0 ? 'secondary' : 'default'}
                    size={Object.keys(shotKeyFrames).length > 0 ? 'sm' : 'default'}
                  >
                    <Film className="h-4 w-4" />
                    {Object.keys(shotKeyFrames).length > 0 ? 'Regenerate boards' : 'Generate boards'}
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                )
              )}

            </div>
          </div>

          {/* Sync prompts from references — shown when at least one ref is approved */}
          {hasAnyApproved && (
            <div className="border-t border-stone-100 pt-4 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-medium text-stone-700">Sync shot prompts from references</p>
                  <p className="text-xs text-stone-400 mt-0.5">
                    Rewrites appearance descriptions in affected shot prompts to match your approved reference images.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={syncingPrompts || !('id' in state)}
                  onClick={() => { if ('id' in state) void syncPrompts(state.id); }}
                >
                  {syncingPrompts ? (
                    <><Loader2 className="h-3.5 w-3.5 animate-spin" />Syncing…</>
                  ) : (
                    'Sync prompts'
                  )}
                </Button>
              </div>
              {syncLog.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowSyncLog((v) => !v)}
                    className="text-xs text-stone-400 hover:text-stone-600 transition-colors"
                  >
                    {showSyncLog ? '▾ Hide log' : '▸ Show log'}
                  </button>
                  {showSyncLog && (
                    <div className="mt-1.5 rounded-lg bg-stone-50 border border-stone-100 p-2.5 space-y-1 max-h-40 overflow-y-auto">
                      {syncLog.map((line, i) => (
                        <p key={i} className="text-xs text-stone-600 font-mono leading-snug">{line}</p>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── Tab content ── */}

      {/* Storyboard tab */}
      {activeTab === 'storyboard' && (
        <div className="space-y-4">
          {/* Input form — empty state */}
          {state.phase === 'empty' && (
            <div className="glass rounded-2xl p-6 space-y-4">
              <Textarea
                placeholder="INT. PIER - LATE AFTERNOON&#10;&#10;Leo, 8, stands at the rail with his crimson kite..."
                value={script}
                onChange={(e) => setScript(e.target.value)}
                className="min-h-[280px] font-mono text-xs"
              />
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-stone-600">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reviewBible}
                    onChange={(e) => {
                      setReviewBible(e.target.checked);
                      try { window.localStorage.setItem('loomer-review-bible', e.target.checked ? '1' : '0'); } catch { /* private mode */ }
                    }}
                    className="h-3.5 w-3.5 rounded border-stone-300"
                    data-testid="review-bible-toggle"
                  />
                  Pause after the bible so I can check it
                </label>
                {earlierBoards.length > 0 && (
                  <label className="flex items-center gap-2">
                    Continue the cast from
                    <select
                      value={continueFrom}
                      onChange={(e) => setContinueFrom(e.target.value)}
                      className="h-7 max-w-[220px] rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-700"
                      data-testid="continue-from"
                    >
                      <option value="">a new bible</option>
                      {earlierBoards.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.title}{b.shot_count ? ` (${b.shot_count} shots)` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="flex items-center justify-between">
                <span className="text-xs text-stone-400">
                  {script.length > 0 ? `${script.length} chars` : ''}
                </span>
                <Button onClick={() => { void generate(); }} disabled={!script.trim()}>
                  Generate storyboard
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}

          {/* Error */}
          {state.phase === 'error' && (
            <div className="glass rounded-2xl p-6 border-red-200/60 bg-red-50/40 space-y-3">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="h-4 w-4 flex-shrink-0" />
                <span className="font-medium text-sm">Something went wrong</span>
              </div>
              <p className="text-sm text-red-600 whitespace-pre-wrap">{state.message}</p>
              <Button variant="secondary" size="sm" onClick={() => setState({ phase: 'empty' })}>
                Try again
              </Button>
            </div>
          )}

          {/* Bible checkpoint */}
          {state.phase === 'reviewing_plan' && (
            <PlanReview
              plan={state.plan}
              saving={planSaving}
              onContinue={(edited) => { void continueFromReview(state.info, edited); }}
              onCancel={cancelActive}
            />
          )}

          {/* Some shots failed every retry */}
          {state.phase === 'writing_incomplete' && (
            <div className="glass rounded-2xl p-6 space-y-3 border-amber-200/70 bg-amber-50/40" data-testid="writing-incomplete">
              <div className="flex items-center gap-2 text-amber-800">
                <AlertTriangle className="h-4 w-4 flex-shrink-0" />
                <span className="font-medium text-sm">
                  {state.missing.length} of {state.info.totalShots} shots could not be written
                </span>
              </div>
              <p className="text-sm text-stone-600">
                Shot{state.missing.length === 1 ? '' : 's'} {state.missing.map((n) => String(n).padStart(2, '0')).join(', ')} failed
                three attempts. Everything else is saved. Retrying asks only for the missing shots.
                Continuing without them gives a board that stops before shot {String(state.missing[0]).padStart(2, '0')},
                because a board cannot have a gap in its numbering.
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <Button size="sm" onClick={() => { setStageStartedAt(Date.now()); void writeShots(state.info); }}>
                  Retry the missing shots
                </Button>
                {state.missing[0]! > 1 && (
                  <Button variant="secondary" size="sm" onClick={() => { void assembleAndParse(state.info); }}>
                    Continue with shots 01–{String(state.missing[0]! - 1).padStart(2, '0')}
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={cancelActive}>Cancel</Button>
              </div>
            </div>
          )}

          {/* Progress — one instance across writing and parsing, so the
              step timings survive the hand-over between them. */}
          {(isGenerating || isParsing) && (
            <div className="space-y-3">
              {/* Sticky so the countdown stays on screen while the markdown
                  preview below it grows past the fold. */}
              <div className="sticky top-20 z-10">
                <GenerationProgress
                  stage={isParsing ? 'parsing' : 'writing'}
                  markdown={'markdown' in state ? state.markdown : ''}
                  parseStats={isParsing ? parseStats : null}
                  startedAt={stageStartedAt}
                  scriptChars={script.length}
                  fanOut={fanOut}
                />
              </div>
              <div className="flex justify-end">
                <Button variant="ghost" size="sm" className="h-6 px-2 text-xs text-stone-400 hover:text-stone-600" onClick={cancelActive}>
                  <X className="h-3 w-3 mr-1" />Cancel
                </Button>
              </div>
              <WaitCard estimate="Good moment for a coffee." />
              {isGenerating && (
                <pre className="text-xs font-mono text-stone-600 bg-stone-50/60 rounded-xl p-4 overflow-auto max-h-[500px] whitespace-pre-wrap leading-relaxed border border-stone-100">
                  {'markdown' in state ? state.markdown : ''}
                  <span className="inline-block w-1.5 h-3 bg-stone-400 animate-pulse ml-0.5 align-middle" />
                </pre>
              )}
            </div>
          )}

          {/* Loaded — warnings + markdown */}
          {isLoaded && 'markdown' in state && (
            <div className="space-y-3" data-testid="board-loaded">
              {'warnings' in state && state.warnings.length > 0 && (
                <div className="bg-amber-50/60 border border-amber-200/60 rounded-xl p-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-xs font-medium text-amber-700">
                      {state.warnings.length} integrity {state.warnings.length === 1 ? 'warning' : 'warnings'} — non-fatal, storyboard is still usable
                    </p>
                  </div>
                  <p className="text-xs text-amber-600/80">
                    <strong>Bible-injection warnings</strong> fire when a character&apos;s entity name doesn&apos;t appear verbatim in the shot prompt. This is usually a false positive — the storyboard skill often uses pronouns or scene descriptions (&quot;the woman&quot;, &quot;she&quot;) rather than repeating the entity name. The reference image will still be used for conditioning. Warnings about missing descriptions or very short prompts are more likely to need attention.
                  </p>
                  <div className="space-y-1 pt-1 border-t border-amber-200/50">
                    {state.warnings.map((w, i) => (
                      <p key={i} className="text-xs text-amber-700 font-mono leading-snug">• {w}</p>
                    ))}
                  </div>
                </div>
              )}
              <pre className="text-xs font-mono text-stone-600 bg-stone-50/60 rounded-xl p-4 overflow-auto max-h-[600px] whitespace-pre-wrap leading-relaxed border border-stone-100">
                {state.markdown}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Shots tab */}
      {activeTab === 'shots' && isLoaded && 'parsedJson' in state && (
        <div className="space-y-3">
          {/* Redo shot list — re-parses the source script */}
          <div className="flex items-center justify-end gap-2">
            {confirmingReparse ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-stone-500">Re-parse the script? This rebuilds the shot list.</span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => {
                    setConfirmingReparse(false);
                    if ('markdown' in state) void doParse(state.id, state.title, state.markdown);
                  }}
                >
                  Yes, redo
                </Button>
                <button
                  type="button"
                  onClick={() => setConfirmingReparse(false)}
                  className="text-xs text-stone-400 hover:text-stone-700 transition-colors px-1.5 py-1"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingReparse(true)}
                title="Re-parse the source script into a fresh shot list"
                className="flex items-center gap-1.5 text-xs text-stone-500 hover:text-stone-900 transition-colors px-2 py-1 rounded-md hover:bg-stone-100"
              >
                <ScanEye className="h-3.5 w-3.5" />
                Redo shot list
              </button>
            )}
          </div>
          {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
          {(state.parsedJson?.shots ?? []).map((shot: any) => (
            <div key={shot.shot_number as number} className="glass rounded-xl p-4 space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-mono font-semibold text-stone-400 flex-shrink-0 w-7">
                    {(shot.shot_label as string | undefined) ?? String(shot.shot_number as number).padStart(2, '0')}
                  </span>
                  <span className="text-sm font-medium text-stone-900 truncate">{shot.descriptor as string}</span>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <Badge variant="outline" className="text-xs">{shot.grammar?.scale as string}</Badge>
                  <Badge variant="outline" className="text-xs">{shot.grammar?.lens as string}</Badge>
                </div>
              </div>
              <p className="text-xs text-stone-500 pl-9">{shot.function as string}</p>
              {shot.action_beat && (
                <p className="text-xs text-stone-600 pl-9 leading-relaxed">{shot.action_beat as string}</p>
              )}
              {(shot.continuity?.characters as string[] | undefined)?.length ? (
                <div className="pl-9 flex flex-wrap items-center gap-1.5">
                  {(shot.continuity.characters as string[]).map((c) => (
                    <span key={c} className="text-xs font-mono text-stone-400 bg-stone-100 rounded px-1.5 py-0.5">{c}</span>
                  ))}
                  <span className="text-xs font-mono text-stone-400 bg-stone-100 rounded px-1.5 py-0.5">
                    {shot.continuity.location_id as string}
                  </span>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {/* Images tab */}
      {activeTab === 'images' && isLoaded && 'parsedJson' in state && (
        <div className="space-y-6">
          {refsInOtherStyle.length > 0 && state.phase !== 'generating_refs' && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-2" data-testid="ref-style-notice">
              <p className="text-sm text-amber-900">
                <strong>
                  {refsInOtherStyle.length} approved reference{refsInOtherStyle.length === 1 ? ' was' : 's were'} made in{' '}
                  {[...new Set(refsInOtherStyle.map((m) => describeStyleKey(m.madeIn, (sid) => savedStyles.find((x) => x.id === sid)?.name ?? null)))].join(' and ')}
                </strong>
                , and this board is now set to {describeStyleKey(styleKey(renderStyle, styleId), (sid) => savedStyles.find((x) => x.id === sid)?.name ?? null)}.
                Frames take their look from the references as well as the style, so expect it to drift from frame to frame.
              </p>
              <p className="text-xs text-amber-800">
                {refsInOtherStyle.map((m) => entityDisplayName(m.entityId)).join(', ')}
              </p>
              <Button
                size="sm"
                variant="secondary"
                disabled={restyling}
                onClick={() => { void restyleReferences(state.id, refsInOtherStyle.map((m) => m.entityId)); }}
                data-testid="restyle-refs"
              >
                {restyling && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Re-render {refsInOtherStyle.length === 1 ? 'it' : `these ${refsInOtherStyle.length}`} in this style, same subject
              </Button>
              <p className="text-[11px] text-amber-800/80">
                Two new versions each, charged as usual. They arrive as candidates to approve; nothing changes until you pick one.
              </p>
            </div>
          )}
          {totalEntities === 0 && state.phase !== 'generating_refs' && (
            <div className="flex flex-col items-center justify-center py-16 text-stone-400 space-y-3">
              <ImageIcon className="h-8 w-8" />
              <p className="text-sm">No reference stills yet.</p>
              <p className="text-xs text-center">Choose your settings above, then click Generate reference stills.</p>
            </div>
          )}
          <EntitySection
            title="Characters"
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            entities={(state.parsedJson?.characters ?? []).map((c: any) => ({ id: c.id as string, name: c.name as string }))}
            storyboardId={state.id}
            refStills={refStills}
            onApprove={(entityId, url) => void approveRef(state.id, entityId, url)}
            onUploaded={(entityId, url, candidates) => {
              setRefMadeIn((prev) => withMadeIn(prev, [url], UPLOADED));
              setRefStills((prev) => ({ ...prev, [entityId]: { status: 'done', candidates, selected: url } }));
            }}
            onFineTuned={(entityId, candidates) => {
              adoptNewCandidates(entityId, candidates);
              setRefStills((prev) => ({
                ...prev,
                [entityId]: { status: 'done', candidates, selected: prev[entityId]?.selected ?? null },
              }));
            }}
          />
          <EntitySection
            title="Locations"
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            entities={(state.parsedJson?.locations ?? []).map((l: any) => ({ id: l.id as string, name: l.name as string }))}
            storyboardId={state.id}
            refStills={refStills}
            onApprove={(entityId, url) => void approveRef(state.id, entityId, url)}
            onUploaded={(entityId, url, candidates) => {
              setRefMadeIn((prev) => withMadeIn(prev, [url], UPLOADED));
              setRefStills((prev) => ({ ...prev, [entityId]: { status: 'done', candidates, selected: url } }));
            }}
            onFineTuned={(entityId, candidates) => {
              adoptNewCandidates(entityId, candidates);
              setRefStills((prev) => ({
                ...prev,
                [entityId]: { status: 'done', candidates, selected: prev[entityId]?.selected ?? null },
              }));
            }}
          />
          <EntitySection
            title="Props"
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            entities={(state.parsedJson?.props ?? []).filter((p: any) => p.generates_reference_still as boolean).map((p: any) => ({ id: p.id as string, name: p.name as string }))}
            storyboardId={state.id}
            refStills={refStills}
            onApprove={(entityId, url) => void approveRef(state.id, entityId, url)}
            onUploaded={(entityId, url, candidates) => {
              setRefMadeIn((prev) => withMadeIn(prev, [url], UPLOADED));
              setRefStills((prev) => ({ ...prev, [entityId]: { status: 'done', candidates, selected: url } }));
            }}
            onFineTuned={(entityId, candidates) => {
              adoptNewCandidates(entityId, candidates);
              setRefStills((prev) => ({
                ...prev,
                [entityId]: { status: 'done', candidates, selected: prev[entityId]?.selected ?? null },
              }));
            }}
          />
        </div>
      )}

      {/* Boards tab */}
      {activeTab === 'boards' && isLoaded && 'parsedJson' in state && (
        <div className="space-y-4">
          {/* Boards toolbar */}
          {shotsTotal > 0 && (
            <div className="flex items-center gap-3 flex-wrap">
              {'id' in state && shotsDone > 0 && !shotsGenerating && (
                <ExportMenu storyboardId={state.id} />
              )}
              {'id' in state && Object.values(shotKeyFrames).some((f) => f.status === 'done' && f.url) && (
                <a
                  href={`/api/storyboard/${state.id}/download-zip`}
                  download
                  className="flex items-center gap-1.5 text-xs text-stone-600 border border-stone-200 rounded-lg px-3 py-1.5 hover:bg-white/70 transition-colors bg-white/40"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download ZIP
                </a>
              )}
              {/* Camera arrows toggle — sketch mode only */}
              {'id' in state && shotsDone > 0 && renderStyle === 'WATERCOLOUR_SKETCH' && (
                <button
                  type="button"
                  onClick={() => setShowArrows((v) => !v)}
                  className={`flex items-center gap-1.5 text-xs border rounded-lg px-3 py-1.5 transition-colors ${
                    showArrows
                      ? 'bg-stone-900 text-white border-stone-900'
                      : 'text-stone-600 border-stone-200 hover:bg-white/70 bg-white/40'
                  }`}
                  title="Toggle camera movement arrows"
                >
                  <Film className="h-3.5 w-3.5" />
                  Arrows
                </button>
              )}
              {'id' in state && staleShotNumbers.length > 0 && !shotsGenerating && (
                <button
                  type="button"
                  onClick={() => { if ('id' in state) void startShotGeneration(state.id, staleShotNumbers); }}
                  className="flex items-center gap-1.5 text-xs text-amber-800 border border-amber-300 bg-amber-50 rounded-lg px-3 py-1.5 hover:bg-amber-100 transition-colors"
                  title="These frames were rendered before a reference, prompt or style changed. Re-rendering uses credits; the current renders stay in each frame's history."
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {staleShotNumbers.length} frame{staleShotNumbers.length === 1 ? '' : 's'} out of date — re-render
                </button>
              )}
              {continuitySummary && !continuityChecking && (
                <span className={`text-xs ${continuityIssues.length === 0 ? 'text-green-700' : 'text-amber-700'}`}>
                  {continuitySummary}
                </span>
              )}
              {continuityIssues.length > 0 && (
                <button
                  onClick={() => { setContinuityIssues([]); setContinuitySummary(null); }}
                  className="text-xs text-stone-400 hover:text-stone-600"
                >
                  Clear
                </button>
              )}
            </div>
          )}

          {shotsTotal === 0 && !shotsGenerating && (
            <div className="flex flex-col items-center justify-center py-16 text-stone-400 space-y-3">
              <Film className="h-8 w-8" />
              <p className="text-sm">No boards generated yet.</p>
            </div>
          )}
          {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
          {(state.parsedJson?.shots ?? []).map((shot: any, shotIdx: number) => {
            const n = String(shot.shot_number as number);
            const frame = shotKeyFrames[n];
            // Version history — index 0 = current render, 1 = previous, etc.
            const histIdx = shotHistoryIndex[n] ?? 0;
            const allUrls = frame?.url
              ? [frame.url, ...(frame.history ?? [])]
              : (frame?.history ?? []);
            const displayUrl = allUrls[histIdx] ?? null;
            const hasHistory = allUrls.length > 1;
            return (
              <div key={n}>
                {/* Insert / drop zone above this card */}
                {'id' in state && !shotsGenerating && (
                  <InsertZoneRow
                    dragging={draggingIdx !== null}
                    active={dragOverZone === shotIdx}
                    onInsert={() => setInsertAt(shotIdx + 1)}
                    onDragEnter={() => setDragOverZone(shotIdx)}
                    onDrop={() => {
                      const f = draggingIdx;
                      setDraggingIdx(null);
                      setDragOverZone(null);
                      if (f !== null && 'id' in state) void reorderShot(state.id, f, shotIdx);
                    }}
                  />
                )}
                <div className={`glass rounded-xl overflow-hidden relative group/card transition-opacity ${draggingIdx === shotIdx ? 'opacity-40' : ''}`}>
                {/* Image area — relative so overlays can be absolutely positioned */}
                <div className="relative">
                  {/* Drag handle — reorder by dragging into a zone */}
                  {'id' in state && !shotsGenerating && (
                    <div
                      draggable
                      onDragStart={(e) => { setDraggingIdx(shotIdx); e.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={() => { setDraggingIdx(null); setDragOverZone(null); }}
                      className="absolute top-2 left-2 z-10 h-7 w-7 flex items-center justify-center rounded-full bg-white/80 shadow-sm cursor-grab active:cursor-grabbing opacity-0 group-hover/card:opacity-100 transition-opacity"
                      title="Drag to reorder"
                    >
                      <GripVertical className="h-3.5 w-3.5 text-stone-600" />
                    </div>
                  )}
                  {/* Delete frame — two-step, confirm replaces the card overlay */}
                  {'id' in state && !shotsGenerating && (state.parsedJson as { shots?: unknown[] })?.shots
                    && ((state.parsedJson as { shots: unknown[] }).shots.length > 1) && (
                    <div className="absolute top-2 left-11 z-10">
                      {pendingDelete === (shot.shot_number as number) ? (
                        <div className="flex items-center gap-1 rounded-full bg-white/95 shadow-sm pl-2.5 pr-1 py-1">
                          <span className="text-[11px] text-stone-700 whitespace-nowrap">Delete frame?</span>
                          <button
                            type="button"
                            onClick={() => { void deleteShot(state.id, shot.shot_number as number); }}
                            className="h-5 px-1.5 rounded text-[11px] font-medium text-red-600 hover:bg-red-50 transition-colors"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            className="h-5 w-5 flex items-center justify-center rounded hover:bg-stone-100 transition-colors"
                            title="Keep"
                          >
                            <X className="h-3 w-3 text-stone-500" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPendingDelete(shot.shot_number as number)}
                          className="h-7 w-7 flex items-center justify-center rounded-full bg-white/80 shadow-sm opacity-0 group-hover/card:opacity-100 transition-opacity hover:text-red-600"
                          title="Delete this frame"
                        >
                          <Trash2 className="h-3.5 w-3.5 text-stone-600 hover:text-red-600" />
                        </button>
                      )}
                    </div>
                  )}
                  {frame?.status === 'done' && displayUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={displayUrl}
                      alt={`Shot ${n} — ${shot.descriptor as string}`}
                      loading="lazy"
                      decoding="async"
                      className="w-full object-cover"
                      style={{ aspectRatio: frameAspect }}
                    />
                  ) : (
                    <div className="w-full bg-stone-100 flex items-center justify-center" style={{ aspectRatio: frameAspect }}>
                      {frame?.status === 'generating' ? (
                        <div className="flex items-center gap-2 text-stone-400 text-xs">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Generating…
                        </div>
                      ) : frame?.status === 'error' ? (
                        <div className="flex items-center gap-2 text-red-400 text-xs px-4 text-center">
                          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
                          {frame.error ?? 'Generation failed'}
                        </div>
                      ) : (
                        <div className="text-stone-300 text-xs">Pending</div>
                      )}
                    </div>
                  )}
                  {/* Camera movement arrows overlay — watercolour/sketch mode only */}
                  {showArrows && renderStyle === 'WATERCOLOUR_SKETCH' && frame?.status === 'done' && (
                    <CameraArrows grammar={shot.grammar} />
                  )}
                  {/* Out-of-date marker — the board changed after this frame was rendered */}
                  {frame?.status === 'done' && staleByShot[n] && histIdx === 0 && (
                    <div
                      className="absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-amber-500/95 text-white text-[11px] font-medium px-2 py-1 shadow-sm"
                      title={staleByShot[n]!.map((r) => describeStaleReason(r, entityDisplayName)).join('\n')}
                    >
                      <AlertTriangle className="h-3 w-3" />
                      Out of date
                    </div>
                  )}
                  {/* Version history nav — shown when there are older renders */}
                  {hasHistory && frame?.status === 'done' && (
                    <div className="absolute bottom-2 left-2 flex items-center gap-1 bg-black/70 backdrop-blur-sm rounded-full px-2 py-1">
                      <button
                        type="button"
                        onClick={() => setShotHistoryIndex((prev) => ({ ...prev, [n]: Math.min((prev[n] ?? 0) + 1, allUrls.length - 1) }))}
                        disabled={(shotHistoryIndex[n] ?? 0) >= allUrls.length - 1}
                        className="text-white disabled:opacity-30 hover:text-stone-200 transition-colors"
                        title="Older render"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <span className="text-white text-xs font-mono tabular-nums">
                        {histIdx === 0 ? 'latest' : `−${histIdx}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShotHistoryIndex((prev) => ({ ...prev, [n]: Math.max((prev[n] ?? 0) - 1, 0) }))}
                        disabled={(shotHistoryIndex[n] ?? 0) === 0}
                        className="text-white disabled:opacity-30 hover:text-stone-200 transition-colors"
                        title="Newer render"
                      >
                        <ChevronRightIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  {/* Regen button — only show once there is a frame (done or error) */}
                  {'id' in state && (frame?.status === 'done' || frame?.status === 'error') && (
                    <div className="absolute top-2 right-2">
                      <FrameEditor
                        storyboardId={state.id}
                        shot={shot as unknown as ParsedStoryboard['shots'][number]}
                        parsed={state.parsedJson as unknown as ParsedStoryboard}
                        frames={shotKeyFrames}
                        refUrl={(entityId) => refStills[entityId]?.selected ?? null}
                        frameAspect={frameAspect}
                        onBoardChange={applyBoardChange}
                        onRendered={({ url, history, keyFramePrompt, inputs, promptEdited }) => {
                          setShotKeyFrames((prev) => ({
                            ...prev,
                            [n]: {
                              ...prev[n],
                              status: 'done', url,
                              history: history ?? prev[n]?.history,
                              inputs: inputs ?? null,
                              promptEdited: promptEdited || prev[n]?.promptEdited,
                            },
                          }));
                          // The server persisted an edited prompt — adopt it, or
                          // reopening the editor would show the old text.
                          if (keyFramePrompt) {
                            updateShotPrompt(shot.shot_number as number, keyFramePrompt);
                          }
                          // Reset to latest render and clear continuity issues
                          setShotHistoryIndex((prev) => ({ ...prev, [n]: 0 }));
                          setContinuityIssues((prev) => prev.filter((i) => i.shot_number !== (shot.shot_number as number)));
                        }}
                      />
                    </div>
                  )}
                  {/* Continuity issue panel */}
                  {continuityIssues.filter((i) => i.shot_number === (shot.shot_number as number)).map((issue, idx) => (
                    <div
                      key={idx}
                      className="absolute bottom-2 left-2 right-12 rounded-lg bg-white px-2.5 py-1.5 text-xs flex items-center gap-2 shadow-md"
                    >
                      <AlertTriangle className="h-3 w-3 flex-shrink-0 text-amber-500" />
                      <span className="flex-1 leading-tight text-stone-800">{issue.description}</span>
                      {'id' in state && (
                        <button
                          type="button"
                          title="Regenerate using this fix"
                          disabled={continuityFixing.has(shot.shot_number as number)}
                          onClick={async () => {
                            const sn = shot.shot_number as number;
                            setContinuityFixing((prev) => new Set(prev).add(sn));
                            try {
                              const r = await fetch(`/api/storyboard/${state.id}/regen-shot`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ shotNumber: sn, variations: [issue.description] }),
                              });
                              if (r.ok) {
                                const d = await r.json() as { url: string; history?: string[]; inputs?: ShotKeyFrames[string]['inputs'] };
                                setShotKeyFrames((prev) => ({
                                  ...prev,
                                  [String(sn)]: {
                                    ...prev[String(sn)], status: 'done', url: d.url,
                                    history: d.history ?? prev[String(sn)]?.history, inputs: d.inputs ?? null,
                                  },
                                }));
                                setContinuityIssues((prev) => prev.filter((i) => i.shot_number !== sn));
                              }
                            } catch { /* ignore */ }
                            setContinuityFixing((prev) => { const s = new Set(prev); s.delete(sn); return s; });
                          }}
                          className="flex-shrink-0 h-5 w-5 flex items-center justify-center rounded hover:bg-stone-100 transition-colors disabled:opacity-40"
                        >
                          {continuityFixing.has(shot.shot_number as number)
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin text-stone-500" />
                            : <Check className="h-3.5 w-3.5 text-green-600" />}
                        </button>
                      )}
                      <button
                        type="button"
                        title="Dismiss"
                        onClick={() => {
                          const sn = shot.shot_number as number;
                          let removed = false;
                          setContinuityIssues((prev) => prev.filter((item) => {
                            if (!removed && item.shot_number === sn && item.description === issue.description) {
                              removed = true;
                              return false;
                            }
                            return true;
                          }));
                        }}
                        className="flex-shrink-0 h-5 w-5 flex items-center justify-center rounded hover:bg-stone-100 transition-colors"
                      >
                        <X className="h-3.5 w-3.5 text-stone-400" />
                      </button>
                    </div>
                  ))}
                </div>
                {/* Metadata */}
                <div className="p-4 space-y-1.5">
                  {/* What the shot list says about the cuts either side — a prompt to look, not a verdict */}
                  {(cutNotesByShot[n] ?? []).map((note, i) => (
                    <p key={i} className="flex items-start gap-1.5 text-[11px] text-amber-800" title={note.text} data-testid="card-cut-note">
                      <AlertTriangle className="h-3 w-3 flex-shrink-0 mt-0.5" />
                      {note.short}
                    </p>
                  ))}
                  <div className="flex items-baseline gap-2.5">
                    <span className="text-[11px] font-mono font-semibold text-stone-400 tabular-nums w-7 flex-shrink-0">
                      {(shot.shot_label as string | undefined) ?? String(shot.shot_number as number).padStart(2, '0')}
                    </span>
                    <span className="text-sm font-semibold text-stone-900 leading-snug">{shot.descriptor as string}</span>
                  </div>
                  <p className="text-[13px] text-stone-600 leading-relaxed pl-[38px]">{shot.function as string}</p>
                  <div className="flex items-center gap-1.5 pl-[38px] pt-1 flex-wrap">
                    <span className="text-[11px] font-mono uppercase tracking-wide text-stone-600 bg-stone-100 rounded-md px-1.5 py-0.5">{shot.grammar?.scale as string}</span>
                    <span className="text-[11px] font-mono text-stone-600 bg-stone-100 rounded-md px-1.5 py-0.5">{shot.grammar?.lens as string}</span>
                    <span className="text-[11px] font-mono text-stone-600 bg-stone-100 rounded-md px-1.5 py-0.5">{shot.duration?.veo as number}s</span>
                  </div>
                  {(shot.dialogue_vo || editingVoShot === (shot.shot_number as number)) && (
                    <div className="pl-[38px] pt-1 group/vo flex items-start gap-1.5">
                      {editingVoShot === (shot.shot_number as number) ? (
                        <>
                          <textarea
                            autoFocus
                            rows={2}
                            value={voEditText}
                            onChange={(e) => setVoEditText(e.target.value)}
                            className="flex-1 text-xs rounded border border-stone-300 bg-white px-2 py-1 resize-none focus:outline-none focus:ring-1 focus:ring-stone-400 text-stone-800"
                          />
                          <div className="flex flex-col gap-1 flex-shrink-0 pt-0.5">
                            <button
                              type="button"
                              onClick={async () => {
                                if (!('id' in state)) return;
                                const sn = shot.shot_number as number;
                                await fetch(`/api/storyboard/${state.id}/patch-shot`, {
                                  method: 'PATCH',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ shotNumber: sn, dialogue_vo: voEditText }),
                                });
                                setState((prev) => {
                                  if (!('parsedJson' in prev)) return prev;
                                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                                  const updatedShots = (prev.parsedJson as any).shots.map((s: any) =>
                                    s.shot_number === sn ? { ...s, dialogue_vo: voEditText || undefined } : s
                                  );
                                  return { ...prev, parsedJson: { ...(prev.parsedJson as object), shots: updatedShots } };
                                });
                                setEditingVoShot(null);
                              }}
                              className="text-xs px-1.5 py-0.5 rounded bg-stone-900 text-white hover:bg-stone-700 transition-colors"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingVoShot(null)}
                              className="text-xs px-1.5 py-0.5 rounded border border-stone-200 text-stone-500 hover:text-stone-900 transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <p className="flex-1 text-[13px] text-stone-700 italic leading-relaxed">&ldquo;{shot.dialogue_vo as string}&rdquo;</p>
                          <button
                            type="button"
                            title="Edit VO / dialogue"
                            onClick={() => {
                              setVoEditText((shot.dialogue_vo as string) ?? '');
                              setEditingVoShot(shot.shot_number as number);
                            }}
                            className="opacity-0 group-hover/vo:opacity-100 transition-opacity flex-shrink-0 mt-0.5 p-0.5 rounded hover:bg-stone-100"
                          >
                            <Pencil className="h-3 w-3 text-stone-400" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
                </div>
              </div>
            );
          })}

          {/* End card — the board's closing frame, if one has been built */}
          {endCard?.composited_url && (
            <div className="glass rounded-xl overflow-hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={endCard.composited_url}
                alt="End card"
                loading="lazy"
                decoding="async"
                className="w-full aspect-video object-cover"
              />
              <div className="px-4 py-2.5 flex items-center justify-between">
                <p className="text-xs text-stone-500">End card</p>
                {endCard.endline && (
                  <p className="text-xs text-stone-400 italic truncate ml-3">{endCard.endline}</p>
                )}
              </div>
            </div>
          )}

          {/* Trailing add-frame target (also the end drop zone while dragging) */}
          {'id' in state && shotsTotal > 0 && !shotsGenerating && 'parsedJson' in state && (
            <div
              className="flex justify-center pt-1"
              onDragOver={(e) => {
                if (draggingIdx === null) return;
                e.preventDefault();
                setDragOverZone((state.parsedJson?.shots ?? []).length);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const f = draggingIdx;
                const zone = (state.parsedJson?.shots ?? []).length;
                setDraggingIdx(null);
                setDragOverZone(null);
                if (f !== null) void reorderShot(state.id, f, zone);
              }}
            >
              {draggingIdx !== null ? (
                <div className={`w-full mx-1 rounded-full transition-all ${dragOverZone === (state.parsedJson?.shots ?? []).length ? 'h-1.5 bg-stone-900' : 'h-0.5 bg-stone-300'}`} />
              ) : (
                <button
                  type="button"
                  onClick={() => setInsertAt((state.parsedJson?.shots ?? []).length + 1)}
                  className="flex items-center gap-1.5 text-xs text-stone-500 hover:text-stone-900 border border-dashed border-stone-300 hover:border-stone-500 rounded-full px-4 py-2 transition-colors bg-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add frame at end
                </button>
              )}
            </div>
          )}

          {/* End-card controls sit at the foot of the board — it's the closing
              frame, so it belongs after the frames, not up in generation setup. */}
          {'id' in state && 'parsedJson' in state && !shotsGenerating && shotsTotal > 0 && (
            <div className="glass rounded-2xl p-6 mt-2">
              <EndCardPanel
                storyboardId={state.id}
                lastFrameUrl={(() => {
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsedJson is untyped board JSON
                  const shots = ((state.parsedJson as any)?.shots ?? []) as { shot_number: number }[];
                  const last = shots[shots.length - 1];
                  return last ? (shotKeyFrames[String(last.shot_number)]?.url ?? null) : null;
                })()}
                endCard={endCard}
                onChange={setEndCard}
              />
            </div>
          )}

          {/* Insert-frame composer */}
          {insertAt !== null && 'id' in state && 'parsedJson' in state && (
            <InsertFrameDialog
              storyboardId={state.id}
              position={insertAt}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              characters={((state.parsedJson as any).characters ?? []).map((c: any) => ({ id: c.id as string, name: c.name as string }))}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              locations={((state.parsedJson as any).locations ?? []).map((l: any) => ({ id: l.id as string, name: l.name as string }))}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              props={((state.parsedJson as any).props ?? []).map((pr: any) => ({ id: pr.id as string, name: pr.name as string }))}
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              defaultLocationId={((state.parsedJson as any).shots ?? [])[Math.max(0, insertAt - 2)]?.continuity?.location_id ?? null}
              onClose={() => setInsertAt(null)}
              onInserted={(sn) => { void handleInserted(state.id, sn); }}
            />
          )}
        </div>
      )}


      {/* Animatic tab */}
      {activeTab === 'animatic' && 'parsedJson' in state && (
        <Animatic
          shots={
            endCard?.composited_url
              ? [...(state.parsedJson?.shots ?? []), END_CARD_SHOT]
              : (state.parsedJson?.shots ?? [])
          }
          shotKeyFrames={
            endCard?.composited_url
              ? {
                  ...shotKeyFrames,
                  [String(END_CARD_SHOT.shot_number)]: {
                    status: 'done', url: endCard.composited_url,
                  },
                }
              : shotKeyFrames
          }
          storyboardTitle={'title' in state ? state.title : 'Untitled'}
          storyboardId={'id' in state ? state.id : undefined}
          aspectRatio={boardAspect}
          initialAudioUrl={audioUrl}
          initialTrimStart={audioTrimStart}
          voiceOvers={voiceOvers}
        />
      )}

      {/* Voice-over sits under the animatic's own controls. */}
      {activeTab === 'animatic' && 'id' in state && 'parsedJson' in state && (
        <div className="glass rounded-2xl p-6">
          <VoiceOverPanel
            storyboardId={state.id}
            lineCount={voiceOverLines(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsedJson is untyped board JSON
              ((state.parsedJson as any)?.shots ?? []) as { shot_number: number; dialogue_vo?: string | null }[],
            ).length}
            voiceOvers={voiceOvers}
            savedVoice={savedVoice}
            onChange={setVoiceOvers}
            onCreditError={(message) => setNotice({ message, action: 'billing' })}
          />
        </div>
      )}


      {/* How It Works modal */}
      {showHowItWorks && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.55)' }}
          onClick={() => setShowHowItWorks(false)}
        >
          <div
            className="bg-[var(--paper)] max-w-lg w-full"
            style={{ border: '1px solid var(--ink)' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-8 py-5" style={{ borderBottom: '1px solid var(--ink)' }}>
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: '0.22em', textTransform: 'uppercase', color: 'var(--ink)' }}>
                How it works
              </span>
              <button onClick={() => setShowHowItWorks(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ink-dim)', fontSize: 18, lineHeight: 1 }}>✕</button>
            </div>
            {/* Steps */}
            <div className="px-8 py-6 space-y-6">
              {([
                { icon: '01', title: 'Paste your script', body: 'Drop in a screenplay, treatment, or rough beat list. Loomer reads it as a director would.' },
                { icon: '02', title: 'Review the shot list', body: 'The storyboard skill breaks your story into a precise shot list — scale, lens, movement, and continuity all accounted for.' },
                { icon: '03', title: 'Approve reference stills', body: 'Gemini generates candidate stills for each character, location, and prop. Pick the ones that match your vision, or fine-tune with director\'s notes.' },
                { icon: '04', title: 'Generate key frames', body: 'With references locked in, Loomer renders a cinematic key frame for every shot — ready to download as a ZIP or export as a polished PDF contact sheet.' },
              ] as const).map((step) => (
                <div key={step.icon} className="flex gap-5 items-start">
                  <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', color: 'var(--ink-ghost)', flexShrink: 0, paddingTop: 2 }}>{step.icon}</span>
                  <div>
                    <p style={{ fontFamily: "'Instrument Serif', Georgia, serif", fontSize: 16, color: 'var(--ink)', marginBottom: 4 }}>{step.title}</p>
                    <p style={{ fontFamily: "'Newsreader', Georgia, serif", fontSize: 13, lineHeight: 1.55, color: 'var(--ink-dim)' }}>{step.body}</p>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-8 pb-6">
              <button
                onClick={() => setShowHowItWorks(false)}
                style={{ background: '#111', color: '#fff', fontFamily: "'JetBrains Mono', monospace", fontSize: 10, letterSpacing: '0.18em', textTransform: 'uppercase', border: 'none', padding: '10px 20px', cursor: 'pointer', width: '100%' }}
              >
                Got it — let&apos;s make a storyboard
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── EntitySection ────────────────────────────────────────────────────────────

function EntityCard({
  entity,
  still,
  storyboardId,
  onApprove,
  onUploaded,
  onFineTuned,
}: {
  entity: { id: string; name: string };
  still: ReferenceStills[string] | undefined;
  storyboardId: string;
  onApprove: (entityId: string, url: string) => void;
  onUploaded: (entityId: string, url: string, candidates: string[]) => void;
  onFineTuned: (entityId: string, candidates: string[]) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fineTuneOpen, setFineTuneOpen] = useState(false);
  const [fineTuneNotes, setFineTuneNotes] = useState('');
  const [fineTuning, setFineTuning] = useState(false);
  const [fineTuneError, setFineTuneError] = useState<string | null>(null);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append('entityId', entity.id);
      form.append('file', file);
      const res = await fetch(`/api/storyboard/${storyboardId}/upload-ref`, { method: 'POST', body: form });
      if (res.ok) {
        const data = await res.json() as { url: string; candidates: string[] };
        onUploaded(entity.id, data.url, data.candidates);
      }
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleFineTune() {
    setFineTuning(true);
    setFineTuneError(null);
    try {
      const res = await fetch(`/api/storyboard/${storyboardId}/regen-ref`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityId: entity.id, notes: fineTuneNotes }),
      });
      if (!res.ok) {
        const err = await res.json() as { error?: string };
        throw new Error(err.error ?? 'Fine-tune failed');
      }
      const data = await res.json() as { candidates: string[] };
      onFineTuned(entity.id, data.candidates);
      setFineTuneOpen(false);
      setFineTuneNotes('');
    } catch (err) {
      setFineTuneError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setFineTuning(false);
    }
  }

  const isGenerating = still?.status === 'generating';
  const hasError = still?.status === 'error' && still.candidates.length === 0;
  const candidates = still?.candidates ?? [];

  return (
    <div className="glass rounded-xl p-4 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm font-medium text-stone-900">{entity.name}</span>
          <span className="text-xs font-mono text-stone-400 truncate">{entity.id}</span>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {still?.selected && (
            <div className="flex items-center gap-1 text-xs text-green-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Approved
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleUpload}
          />
          {!hasError && (
            <>
              <button
                onClick={() => { setFineTuneOpen((v) => !v); setFineTuneError(null); }}
                disabled={fineTuning}
                className="flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900 transition-colors disabled:opacity-50"
                title="Fine-tune with director's notes"
              >
                <Pencil className="h-3 w-3" />
                Fine-tune
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900 transition-colors disabled:opacity-50"
                title="Upload your own reference image"
              >
                {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <ImageIcon className="h-3 w-3" />}
                Upload
              </button>
            </>
          )}
        </div>
      </div>

      {/* Fine-tune inline form */}
      {fineTuneOpen && (
        <div className="rounded-lg bg-stone-50 border border-stone-200 p-3 space-y-2">
          <textarea
            rows={2}
            value={fineTuneNotes}
            onChange={(e) => setFineTuneNotes(e.target.value)}
            placeholder="e.g. make the jacket leather, shorter hair, add a beard…"
            className="w-full text-xs rounded-md border border-stone-200 bg-white px-2.5 py-1.5 resize-none focus:outline-none focus:ring-1 focus:ring-stone-400 text-stone-800 placeholder:text-stone-400"
            disabled={fineTuning}
          />
          {fineTuneError && (
            <p className="text-xs text-red-600 flex items-center gap-1">
              <AlertTriangle className="h-3 w-3 flex-shrink-0" />
              {fineTuneError}
            </p>
          )}
          <button
            onClick={() => void handleFineTune()}
            disabled={fineTuning || !fineTuneNotes.trim()}
            className="flex items-center gap-1.5 text-xs font-medium text-white bg-stone-800 rounded-md px-2.5 py-1.5 hover:bg-stone-900 transition-colors disabled:opacity-50"
          >
            {fineTuning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Pencil className="h-3 w-3" />}
            {fineTuning ? 'Regenerating…' : 'Regenerate with notes'}
          </button>
        </div>
      )}

      {!still && (
        <p className="text-xs text-stone-400 flex items-center gap-2 py-1">
          <span className="h-2 w-2 rounded-full bg-stone-200 flex-shrink-0" />
          Pending generation
        </p>
      )}

      {isGenerating && candidates.length === 0 && (
        <p className="text-xs text-stone-500 flex items-center gap-2 py-1">
          <Loader2 className="h-3 w-3 animate-spin flex-shrink-0" />
          Generating…
        </p>
      )}

      {hasError && (
        <div className="rounded-lg bg-red-50 border border-red-100 p-3 space-y-2">
          <div className="text-xs text-red-700 flex items-start gap-2">
            <AlertTriangle className="h-3 w-3 flex-shrink-0 mt-0.5" />
            <span>{still.error ?? 'Generation failed'}</span>
          </div>
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="flex items-center gap-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-200 rounded-md px-2.5 py-1.5 hover:bg-stone-50 transition-colors disabled:opacity-50"
          >
            {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <ImageIcon className="h-3 w-3" />}
            {uploading ? 'Uploading…' : 'Upload your own reference'}
          </button>
        </div>
      )}

      {candidates.length > 0 && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {candidates.map((url, i) => {
              const isSelected = still?.selected === url;
              return (
                <button
                  key={url}
                  onClick={() => onApprove(entity.id, url)}
                  className={`relative group rounded-lg overflow-hidden aspect-square border-2 transition-all ${
                    isSelected
                      ? 'border-stone-900 ring-2 ring-stone-900/20'
                      : 'border-transparent hover:border-stone-300'
                  }`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt={`${entity.name} candidate ${i + 1}`} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  {isSelected ? (
                    <div className="absolute inset-0 bg-stone-900/20 flex items-center justify-center">
                      <div className="bg-stone-900 rounded-full p-1">
                        <Check className="h-3 w-3 text-white" />
                      </div>
                    </div>
                  ) : (
                    <div className="absolute inset-0 bg-stone-900/0 group-hover:bg-stone-900/10 transition-colors" />
                  )}
                </button>
              );
            })}
            {isGenerating && (
              <div className="aspect-square rounded-lg border-2 border-dashed border-stone-200 flex items-center justify-center">
                <Loader2 className="h-4 w-4 text-stone-300 animate-spin" />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

interface EntitySectionProps {
  title: string;
  entities: { id: string; name: string }[];
  storyboardId: string;
  refStills: ReferenceStills;
  onApprove: (entityId: string, url: string) => void;
  onUploaded: (entityId: string, url: string, candidates: string[]) => void;
  onFineTuned: (entityId: string, candidates: string[]) => void;
}

function EntitySection({ title, entities, storyboardId, refStills, onApprove, onUploaded, onFineTuned }: EntitySectionProps) {
  if (entities.length === 0) return null;

  return (
    <div className="space-y-3">
      <h4 className="text-xs font-semibold text-stone-500 uppercase tracking-wider">{title}</h4>
      <div className="space-y-4">
        {entities.map((entity) => (
          <EntityCard
            key={entity.id}
            entity={entity}
            still={refStills[entity.id]}
            storyboardId={storyboardId}
            onApprove={onApprove}
            onUploaded={onUploaded}
            onFineTuned={onFineTuned}
          />
        ))}
      </div>
    </div>
  );
}

// ─── Insert / drop zone between shot cards ───────────────────────────────────

function InsertZoneRow({
  dragging,
  active,
  onInsert,
  onDragEnter,
  onDrop,
}: {
  dragging: boolean;
  active: boolean;
  onInsert: () => void;
  onDragEnter: () => void;
  onDrop: () => void;
}) {
  return (
    <div
      className={`group/zone relative flex items-center justify-center transition-all ${dragging ? 'h-8' : 'h-5 -my-1'}`}
      onDragOver={(e) => { if (dragging) { e.preventDefault(); onDragEnter(); } }}
      onDrop={(e) => { e.preventDefault(); onDrop(); }}
    >
      {dragging ? (
        <div className={`w-full mx-1 rounded-full transition-all ${active ? 'h-1.5 bg-stone-900' : 'h-0.5 bg-stone-300'}`} />
      ) : (
        <button
          type="button"
          onClick={onInsert}
          className="opacity-0 group-hover/zone:opacity-100 focus:opacity-100 transition-opacity flex items-center gap-1 px-2.5 py-1 rounded-full border border-dashed border-stone-300 bg-white/90 text-xs text-stone-500 hover:text-stone-900 hover:border-stone-500 shadow-sm"
        >
          <Plus className="h-3 w-3" />
          Add frame
        </button>
      )}
    </div>
  );
}
