'use client';
import { Bug, Keyboard, MemoryStick, Sparkles, Terminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CodeEditor, type CodeEditorHandle } from '@/components/editor/CodeEditor';
import { StackHeapView } from '@/components/inspector/StackHeapView';
import { StepExplainer } from '@/components/inspector/StepExplainer';
import { DebugBar } from '@/components/editor/DebugBar';
import { SeedPopover } from '@/components/editor/SeedPopover';
import { SeedBanner } from '@/components/visualization/SeedBanner';
import { Navbar } from '@/components/layout/Navbar';
import { PlaybackBar, type SelectionPill } from '@/components/layout/PlaybackBar';
import { TabbedDrawer, type DrawerTab } from '@/components/layout/TabbedDrawer';
import { ConsolePane } from '@/components/terminal/ConsolePane';
import { MentorPane } from '@/components/terminal/MentorPane';
import { ProblemsPane } from '@/components/terminal/ProblemsPane';
import { StdinPane } from '@/components/terminal/StdinPane';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { ListStage } from '@/components/visualization/ListStage';
import { RecursionDock } from '@/components/visualization/RecursionDock';
import { RecursionStage } from '@/components/visualization/RecursionStage';
import { UniversalStage } from '@/components/visualization/UniversalStage';
import { useMentorChat } from '@/hooks/useMentorChat';
import { usePlayback } from '@/hooks/usePlayback';
import { useSpeech } from '@/hooks/useSpeech';
import { useStoredFraction } from '@/hooks/useStoredFraction';
import { STDIN_DEFAULT } from '@/lib/mock-data';
import { getCuratedPreset, loadPreset, type Preset } from '@/lib/presets';
import type { Diagnostic, PresetId, SelectionRange, ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useLiveTrace } from '@/src/hooks/useLiveTrace';
import { collectProblems, countLabel, problemMarkers } from '@/src/utils/problems';
import { requestTrace, type RunTraceResult, type SeedInfo, type SeedRequest, type TraceTarget } from '@/src/utils/runTrace';
import { buildListFrames, isListTrace } from '@/src/utils/listModel';
import { buildScenes, isPureListTrace, type StructureKind } from '@/src/renderer/scene';
import { buildCallTree } from '@/src/renderer/callTree';
import { useNarrationScript } from '@/hooks/useNarrationScript';
import { prefetchSpeech } from '@/lib/speechAudio';
import { debugPositions, firstBreakpointHit, positionAt, shownStep, stepOver } from '@/src/utils/debugger';
import { describeChanges, inputReadLine } from '@/src/utils/stepFacts';
import { focusOnLine, projectTraceToSelection, selectionDimmer, stepToFrame } from '@/src/utils/stepFrames';

/** Gap after a narrated line before the next step, at 1× (voice on). */
const VOICE_GAP_MS = 450;
const STRUCTURE_NAMES: Record<StructureKind, string> = {
  array: 'Array',
  stack: 'Stack',
  queue: 'Queue',
  matrix: 'Adjacency matrix / 2D array',
  struct: 'Struct',
  list: 'Singly linked list',
  dlist: 'Doubly linked list',
  tree: 'Tree',
  forest: 'Array of trees (e.g. a Huffman min-heap)',
  buckets: 'Adjacency list / hash table',
  graph: 'Graph',
};

type Resizing = null | 'split' | 'left' | 'right' | 'calls';


/**
 * The run a trace came from (see `lastRun` in `Workbench`): the program, with the selection it was
 * run for and that selection's function inputs, or one function / line run on its own.
 */
type RunContext =
  | { kind: 'program'; selection?: SelectionRange; seeds?: Record<string, string> }
  | { kind: 'target'; target: TraceTarget };
const PROGRAM_RUN: RunContext = { kind: 'program' };

export function Workbench() {
  const [preset, setPreset] = useState<Preset>(() => getCuratedPreset('linked-list'));
  const presetId = preset.id;
  const [steps, setSteps] = useState(preset.steps);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  /** Source that produced the steps on screen (drives the explainer's code line). */
  const [source, setSource] = useState(preset.source);
  /** The code the steps came from (unlike `source`, untouched by a run that failed). null: never compiled (a sample). */
  const [tracedCode, setTracedCode] = useState<string | null>(null);
  /** Live editor text, used for the "edited" dot. */
  const [buffer, setBuffer] = useState(preset.source);
  const [stdin, setStdin] = useState(STDIN_DEFAULT);
  const stdinRef = useRef(stdin);
  stdinRef.current = stdin;
  const [notice, setNotice] = useState<string | null>(null);
  const editorRef = useRef<CodeEditorHandle>(null);
  const runHoldRef = useRef(false);
  const lines = source.split('\n');
  const [voice, setVoice] = useState(false);
  const speech = useSpeech(voice);
  const [selectionRange, setSelectionRange] = useState<SelectionRange | null>(null);
  /** Lines with a red dot. The editor tracks them (they follow their line while code is edited). */
  const [breakpoints, setBreakpoints] = useState<number[]>([]);
  /**
   * Set by a Run with breakpoints: the run on screen is a debug run. It is stopped *before* a line runs
   * (a "position", see `src/utils/debugger.ts`): `stop` is the first breakpoint it reached (0 when it
   * reached none), `at` where Step Over last left it. Step Over and Reset work from it. Anything that
   * replaces the trace (an edit, a sample, a selection or function run) ends it.
   */
  const [debug, setDebug] = useState<{ stop: number; at: number } | null>(null);
  // Canonical address-keyed frames: from the tracer when present, adapted from samples otherwise.
  const frames = useMemo(() => steps.map((item, i) => item.frame ?? stepToFrame(item, i)), [steps]);
  const projectedFrames = useMemo(
    () => (selectionRange ? projectTraceToSelection(frames, selectionRange) : null),
    [frames, selectionRange],
  );
  const selectionUnreached = Boolean(selectionRange && projectedFrames && projectedFrames.length === 0);
  const projectedBySource = useMemo(() => new Map((projectedFrames ?? []).map((pf) => [pf.sourceIndex, pf])), [projectedFrames]);
  // Visualize Selection plays the whole run (so memory before the selection is the starting canvas)
  // but only inside the window from the first to the last step on the selected lines; the steps
  // between passes are dimmed like the selection's own.
  const activeFrames = useMemo(() => {
    if (!selectionRange) return frames;
    if (!projectedFrames?.length) return [];
    const dim = selectionDimmer(selectionRange);
    return frames.map((frame, i) => projectedBySource.get(i) ?? dim(frame));
  }, [selectionRange, projectedFrames, projectedBySource, frames]);
  const activeSteps = useMemo(
    () => (selectionRange && !projectedFrames?.length ? [] : steps),
    [selectionRange, projectedFrames, steps],
  );
  const windowFrom = projectedFrames?.length ? projectedFrames[0].sourceIndex + 1 : 0;
  const windowTo = projectedFrames?.length ? projectedFrames[projectedFrames.length - 1].sourceIndex + 1 : 0;
  /** "Show full execution": playback leaves the selection window. */
  const [fullRun, setFullRun] = useState(false);
  // With voice on, each step waits for its narration to finish, then advances after a short gap.
  const pb = usePlayback(activeSteps.length, 1, {
    holding: voice && speech.speaking,
    gapMs: voice ? VOICE_GAP_MS : undefined,
    window: windowFrom && !fullRun ? { from: windowFrom, to: windowTo } : null,
  });
  // A new selection window opens on its first step.
  const setStepRef = useRef(pb.setStep);
  setStepRef.current = pb.setStep;
  useEffect(() => { if (windowFrom) setStepRef.current(windowFrom); }, [windowFrom, selectionRange]);
  /** Inputs CodeCraft generated for the run on screen, and how to re-run it with others. */
  const [seeded, setSeeded] = useState<{ info: SeedInfo; target: TraceTarget | null } | null>(null);
  const getStdin = useCallback(() => stdinRef.current, []);
  /**
   * What the trace on screen is, so input typed for a scanf resumes that same run: the program (and
   * the function inputs of a selection inside a function nothing calls), or one function / line run
   * on its own with its target and inputs.
   */
  const lastRun = useRef<RunContext>(PROGRAM_RUN);
  const { schedule, invalidate, commit } = useLiveTrace({
    initialSource: preset.source,
    steps,
    stepIndex: pb.step,
    setSteps,
    setStep: pb.setStep,
    setDiagnostics,
    setNotice,
    // A live re-trace replaces the trace with a plain run of the program.
    onApplied: (code) => { lastRun.current = PROGRAM_RUN; setSource(code); setTracedCode(code); },
    holdRef: runHoldRef,
    getStdin,
  });
  /**
   * What is wrong with the code in the editor: compiler findings plus what went wrong in the run (only
   * when the trace on screen is of this very code). One list for the Problems tab, the prompt above the
   * editor and the squiggles.
   */
  const problems = useMemo(
    () => collectProblems({ source: buffer, diagnostics, frames: tracedCode === buffer ? steps.flatMap((item) => item.frame ?? []) : [] }),
    [buffer, diagnostics, tracedCode, steps],
  );
  const markers = useMemo(() => problemMarkers(problems), [problems]);
  const toFix = problems.filter((item) => item.severity !== 'tip');
  const problemPrompt = toFix.length
    ? { tone: toFix[0].severity === 'error' ? 'error' as const : 'warning' as const, count: countLabel(toFix), first: `Line ${toFix[0].line}: ${toFix[0].title}` }
    : null;
  const [view, setView] = useState<ViewMode>(preset.view);
  const [running, setRunning] = useState(false);
  const [leftTab, setLeftTab] = useState('console');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightTab, setRightTab] = useState('memory');
  const [rightOpen, setRightOpen] = useState(true);

  // Pane sizes, remembered per browser. Handles support drag, arrow keys, and double-click to reset.
  const [split, setSplit] = useStoredFraction('codecraft.split', 0.5);
  const [leftDrawer, setLeftDrawer] = useStoredFraction('codecraft.drawer.left', 0.35);
  const [rightDrawer, setRightDrawer] = useStoredFraction('codecraft.drawer.right', 0.4);
  const [callsDock, setCallsDock] = useStoredFraction('codecraft.dock.calls', 0.45);
  // The recursion dock starts closed (the structure is the main act); its open state is remembered.
  const [callsOpen, setCallsOpenState] = useState(false);
  useEffect(() => {
    try { setCallsOpenState(window.localStorage.getItem('codecraft.dock.calls.open') === '1'); } catch { /* storage blocked */ }
  }, []);
  const setCallsOpen = useCallback((open: boolean) => {
    setCallsOpenState(open);
    try { window.localStorage.setItem('codecraft.dock.calls.open', open ? '1' : '0'); } catch { /* storage blocked */ }
  }, []);
  const stageRef = useRef<HTMLDivElement>(null);
  const [resizing, setResizing] = useState<Resizing>(null);
  const mainRef = useRef<HTMLElement>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);

  const step = activeSteps[pb.step - 1] || activeSteps[0] || steps[0];
  const prev = pb.step > 1 ? activeSteps[pb.step - 2] : undefined;
  const next = activeSteps[pb.step];
  // Debugger: stopped before `pending` runs; the memory on screen is from before it.
  const debugging = debug !== null;
  const debugPoints = useMemo(() => (debugging ? debugPositions(steps) : []), [debugging, steps]);
  const pending = debug ? positionAt(debugPoints, pb.step, debug.at, steps.length) : 0;
  const pendingLine = debugPoints[pending - 1]?.line ?? step.line;
  // Debugger focus: only what the line about to run touches stays bright, on the stage and in the panel.
  const pendingText = lines[pendingLine - 1] ?? '';
  const focusing = debugging && !selectionRange && debug.stop > 0 && pending <= debugPoints.length;
  const focusedFrame = useMemo(() => {
    const frame = focusing ? activeFrames[pb.step - 1] : undefined;
    return frame ? focusOnLine(frame, pendingText) : undefined;
  }, [focusing, activeFrames, pb.step, pendingText]);
  const stageFrames = useMemo(
    () => (focusedFrame ? activeFrames.map((frame, i) => (i === pb.step - 1 ? focusedFrame : frame)) : activeFrames),
    [focusedFrame, activeFrames, pb.step],
  );
  const dimmedMemory = useMemo(() => ({
    vars: new Set((focusedFrame?.stack_vars ?? []).filter((v) => v.dimmed).map((v) => `${v.frame}:${v.name}`)),
    nodes: new Set((focusedFrame?.nodes ?? []).filter((node) => node.dimmed).map((node) => node.id)),
  }), [focusedFrame]);
  const currentProjected = pb.step > 0 ? projectedBySource.get(pb.step - 1) : undefined;
  // Arrays whose unused cells the learner unfolded (by address, so a re-run keeps the choice).
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = useCallback((id: string) => setExpanded((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  const scenes = useMemo(() => buildScenes(activeFrames, view, { expanded }), [activeFrames, view, expanded]);
  // Pure singly linked lists keep the three-beat choreography stage in Auto mode (unless selection focus dims nodes).
  const listFrames = useMemo(
    () => (!selectionRange && view === 'auto' && isListTrace(steps) && isPureListTrace(frames, scenes) ? buildListFrames(steps) : null),
    [selectionRange, steps, view, frames, scenes],
  );
  const { setHold } = pb;
  // The function-call tree: shown on its own for pure recursion (fib, factorial), under the memory
  // view when recursion also builds structures (recursive BST insert), and always in the Calls view.
  const callTree = useMemo(() => buildCallTree(activeFrames), [activeFrames]);
  const hasMemory = useMemo(() => activeFrames.some((frame) => frame.nodes.length > 0), [activeFrames]);
  const callsLayout: 'off' | 'full' | 'dock' = selectionUnreached
    ? 'off'
    : view === 'calls'
      ? 'full'
      : view === 'auto' && callTree.recursive ? (hasMemory ? 'dock' : 'full') : 'off';
  const structures = useMemo(
    () => [...new Set((scenes[pb.step - 1]?.structures ?? []).map((item) => STRUCTURE_NAMES[item.kind]))],
    [scenes, pb.step],
  );
  const { speak } = speech;
  const speakMentor = useCallback((text: string) => speak(text, { lane: 'mentor' }), [speak]);
  const passInfo = currentProjected
    ? {
        passIndex: currentProjected.passIndex,
        totalPasses: currentProjected.totalPasses,
        stepInPass: currentProjected.stepInPass,
        passStepCount: currentProjected.passStepCount,
      }
    : undefined;
  const chat = useMentorChat(
    {
      step,
      index: Math.max(1, pb.step),
      total: Math.max(1, pb.total),
      // Code that does not compile never became `source`; the mentor must see what the learner sees.
      code: diagnostics.some((item) => item.severity === 'error') ? buffer : source,
      frame: activeFrames[pb.step - 1],
      previousFrame: pb.step > 1 ? activeFrames[pb.step - 2] : undefined,
      structures,
      selectionRange,
      passInfo,
    },
    speakMentor,
  );

  // With voice on, Alex narrates every step (autoplay and by hand) with a Gemini-written line,
  // at the playback speed, and the player waits for the line to finish.
  const { textFor, lineFor } = useNarrationScript(activeSteps, activeFrames, source, structures, voice, selectionRange);
  const speedRef = useRef(pb.speed);
  speedRef.current = pb.speed;
  /** The value just typed at scanf, and the step index that will consume it after the re-run. */
  const typedInput = useRef<{ index: number; value: string } | null>(null);
  /** The step line last narrated, so a rebuilt trace (live re-trace, same step) does not restart it. */
  const spokenKey = useRef<string | null>(null);
  useEffect(() => {
    if (!voice) { spokenKey.current = null; return; }
    if (pb.step <= 0) return;
    const index = pb.step - 1;
    const current = activeSteps[index];
    if (!current) return;
    // Waiting at scanf: stay quiet and let the student type; the console field says what to do.
    if (current.needsInput) return;
    const key = `${selectionRange ? `${selectionRange.startLine}-${selectionRange.endLine}:` : ''}${index}|${current.line}|${current.title}|${current.detail}`;
    if (key === spokenKey.current && typedInput.current?.index !== index) return;
    spokenKey.current = key;
    // The step that consumed the typed value: say it straight away instead of a generic line.
    const typed = typedInput.current;
    if (typed && typed.index === index) {
      typedInput.current = null;
      speak(inputReadLine(typed.value, describeChanges(activeFrames[index], activeFrames[index - 1])), { rate: speedRef.current });
    } else {
      speak(textFor(index, `${current.title}. ${current.detail}`), { rate: speedRef.current });
    }
    // Generate the next lines' audio while this one plays, so playback does not stall.
    for (const ahead of [index + 1, index + 2]) {
      const upcoming = activeSteps[ahead];
      if (upcoming && !upcoming.needsInput) void textFor(ahead, `${upcoming.title}. ${upcoming.detail}`).then((text) => prefetchSpeech(text));
    }
  }, [pb.step, voice, activeSteps, activeFrames, selectionRange, textFor, speak]);

  /** The sample being fetched (generated samples load their trace on demand). */
  const [loadingPreset, setLoadingPreset] = useState<PresetId | null>(null);
  const presetTicket = useRef(0);
  /** Bumped on every sample load: the editor remounts with the sample's text even when it is the same sample. */
  const [presetLoads, setPresetLoads] = useState(0);
  const changePreset = async (id: PresetId) => {
    const ticket = ++presetTicket.current;
    setLoadingPreset(id);
    let sample: Preset;
    try {
      sample = await loadPreset(id);
    } catch (problem) {
      if (ticket === presetTicket.current) {
        setLoadingPreset(null);
        setNotice(`Could not load that sample (${problem instanceof Error ? problem.message : 'unknown error'}).`);
      }
      return;
    }
    // A newer pick won while this one was loading.
    if (ticket !== presetTicket.current) return;
    setLoadingPreset(null);
    speech.cancel();
    typedInput.current = null;
    spokenKey.current = null;
    lastRun.current = PROGRAM_RUN;
    setSelectionRange(null);
    setSeeded(null);
    setDebug(null);
    setBreakpoints([]);
    invalidate();
    commit(sample.source);
    setPresetLoads((n) => n + 1);
    setPreset(sample);
    setSteps(sample.steps);
    setSource(sample.source);
    setTracedCode(null);
    setBuffer(sample.source);
    setDiagnostics([]);
    setNotice(null);
    setView(sample.view);
    pb.pause();
    pb.setStep(1);
  };
  const onUserEdit = useCallback((code: string) => {
    setBuffer(code);
    setDebug((current) => (current ? null : current));
    setSelectionRange((current) => (current ? null : current));
    setDiagnostics((current) => (current.length ? [] : current));
    setNotice((current) => (current ? null : current));
    schedule(code);
  }, [schedule]);
  /** A run the learner started found something that must be fixed: bring the explanations forward. */
  const promptProblems = (code: string, data: RunTraceResult) => {
    if (data.needsInput) return;
    const found = collectProblems({ source: code, diagnostics: data.diagnostics, frames: data.trace.flatMap((item) => item.frame ?? []) });
    if (found.some((item) => item.severity === 'error')) openProblems();
  };
  const openProblems = () => { setLeftTab('problems'); setLeftOpen(true); };
  /** "End input" (EOF) was pressed for this run: reads past the end of stdin return EOF. */
  const [stdinClosed, setStdinClosed] = useState(false);
  const [sendingInput, setSendingInput] = useState(false);

  /**
   * Traces the editor's code. 'fresh' starts playback from step 1; 'resume' re-runs with more
   * input after a scanf pause and keeps playing from the step the learner is on (the trace is
   * deterministic, so every earlier step is identical).
   */
  const execute = async (
    mode: 'fresh' | 'resume', stdinText: string, eof: boolean, activeSel: SelectionRange | null = selectionRange,
    seedInputs?: TraceTarget['seedInputs'],
  ) => {
    if (runHoldRef.current) return;
    runHoldRef.current = true;
    invalidate();
    if (mode === 'fresh') setRunning(true); else setSendingInput(true);
    const resumeAt = pb.step;
    pb.pause();
    setNotice(null);
    const code = editorRef.current?.getSource() ?? source;
    setSource(code);
    try {
      const data = await requestTrace(code, undefined, stdinText, preset.fileName, eof, activeSel ?? undefined, seedInputs ? { seedInputs } : undefined);
      // A typed seed value that cannot be used: show the form again with the message.
      if (data.needsSeed && activeSel) {
        setSeedRequest({ ...data.needsSeed, target: {}, selection: activeSel });
        return;
      }
      promptProblems(code, data);
      if (data.success) {
        commit(code);
        setTracedCode(code);
        lastRun.current = { kind: 'program', ...(activeSel ? { selection: activeSel } : {}), ...(seedInputs ? { seeds: seedInputs } : {}) };
        setSeedRequest(null);
        setSeeded(data.seeded ? { info: data.seeded, target: null } : null);
        setSteps(data.trace);
        setDiagnostics(data.diagnostics);
        // Crashes and step limits still produce a trace; say what stopped it.
        if (data.error) setNotice(data.error);
        if (mode === 'fresh') {
          // With breakpoints, the run waits before the first one it reaches instead of playing through.
          const points = debugPositions(data.trace);
          const hit = activeSel ? 0 : firstBreakpointHit(points, breakpoints);
          setDebug(!activeSel && breakpoints.length ? { stop: hit, at: hit } : null);
          if (hit) setJumpTo(shownStep(points, hit, data.trace.length));
          else pb.restart();
        } else if (debug) {
          // A debug run stays where the learner stopped it; stepping goes on from there.
          pb.setStep(Math.min(resumeAt, data.trace.length));
        } else {
          // The waiting step is replaced by the read completing, so resume on that same index.
          pb.setStep(Math.min(resumeAt, data.trace.length));
          pb.play();
        }
      } else {
        setDiagnostics(data.diagnostics);
        setNotice(data.error ?? 'The program did not produce a trace.');
      }
    } finally {
      runHoldRef.current = false;
      setRunning(false);
      setSendingInput(false);
    }
  };
  /** Run-to-line / run one function on its own; asks the learner for its inputs when nothing calls it with real data. */
  const [seedRequest, setSeedRequest] = useState<(SeedRequest & {
    target: TraceTarget;
    /** Set when the seeds are for a Visualize Selection run (re-run the selection, not a target). */
    selection?: SelectionRange;
    initial?: Record<string, string>;
  }) | null>(null);
  /** Playback jump that waits for the new trace to be on screen (playback clamps to the old length). */
  const [jumpTo, setJumpTo] = useState<number | null>(null);
  useEffect(() => {
    if (jumpTo === null || activeSteps.length < jumpTo) return;
    pb.setStep(jumpTo);
    setJumpTo(null);
  }, [jumpTo, activeSteps.length, pb]);
  /** `resume`: re-run after a scanf pause with the input typed so far, keeping the learner's step. */
  const runTarget = async (target: TraceTarget, resume?: { stdin: string; eof: boolean }) => {
    if (runHoldRef.current) return;
    runHoldRef.current = true;
    invalidate();
    if (resume) setSendingInput(true); else { setRunning(true); setStdinClosed(false); }
    const resumeAt = pb.step;
    speech.cancel();
    spokenKey.current = null;
    pb.pause();
    setNotice(null);
    const code = editorRef.current?.getSource() ?? source;
    setSource(code);
    try {
      const data = await requestTrace(code, undefined, resume?.stdin ?? stdinRef.current, preset.fileName, resume?.eof ?? false, undefined, target);
      if (data.needsSeed) {
        setSeedRequest({ ...data.needsSeed, target });
        return;
      }
      setSeedRequest(null);
      promptProblems(code, data);
      if (data.success) {
        commit(code);
        setTracedCode(code);
        lastRun.current = { kind: 'target', target };
        setSelectionRange(null);
        setDebug(null);
        setSeeded(data.seeded ? { info: data.seeded, target } : null);
        setSteps(data.trace);
        setDiagnostics(data.diagnostics);
        setNotice(data.error ?? null);
        if (resume) {
          // The waiting step is replaced by the read completing, so go on from that same index.
          pb.setStep(Math.min(resumeAt, data.trace.length));
          pb.play();
        } else {
          // Waiting for a scanf value: open on that step, where the console asks for it.
          const waiting = data.trace[data.trace.length - 1]?.needsInput;
          setJumpTo(waiting ? data.trace.length : (data.initialFrameIndex ?? 0) + 1);
        }
      } else {
        setDiagnostics(data.diagnostics);
        setNotice(data.error ?? 'That could not run.');
      }
    } finally {
      runHoldRef.current = false;
      setRunning(false);
      setSendingInput(false);
    }
  };
  /** "Customize Inputs": the seed form for function parameters, the Input pane for sample stdin. */
  const customizeSeeds = () => {
    if (!seeded) return;
    const { info, target } = seeded;
    if (info.mockStdin) {
      stdinRef.current = info.mockStdin;
      setStdin(info.mockStdin);
      setLeftTab('stdin');
      setLeftOpen(true);
    }
    if (info.seed) {
      setSeedRequest({
        ...info.seed,
        target: target ?? { targetFunction: info.seed.function },
        ...(target ? {} : { selection: selectionRange ?? undefined }),
        initial: info.seed.values,
      });
    }
  };
  const submitSeeds = (seedInputs: TraceTarget['seedInputs']) => {
    if (!seedRequest) return;
    if (seedRequest.selection) void execute('fresh', stdinRef.current, false, seedRequest.selection, seedInputs);
    else void runTarget({ ...seedRequest.target, seedInputs });
  };
  const explainUb = (warning: string) => askMentor(`Line ${step.line}: ${warning}. Why is that dangerous in C, and how do I fix it?`);

  const run = async () => {
    if (running) return;
    setStdinClosed(false);
    await execute('fresh', stdinRef.current, false);
  };
  const handleSelectionChange = (nextSelection: SelectionRange | null) => {
    speech.cancel();
    spokenKey.current = null;
    pb.pause();
    setFullRun(false);
    setDebug(null);
    if (!nextSelection) {
      setSelectionRange(null);
      pb.setStep(1);
      return;
    }
    const code = editorRef.current?.getSource() ?? buffer;
    const totalLines = code.split('\n').length || 1;
    const clamped: SelectionRange = {
      startLine: Math.max(1, Math.min(nextSelection.startLine, totalLines)),
      endLine: Math.max(1, Math.min(nextSelection.endLine, totalLines)),
      selectedText: nextSelection.selectedText,
    };
    setSelectionRange(clamped);
    pb.setStep(1);
    const hasMain = /\bmain\s*\(/.test(code);
    const hasErrors = diagnostics.some((d) => d.severity === 'error');
    // The current run never reaches the selection (main never calls that function, or a sample
    // ran other lines): ask the server, which drives the selected code directly.
    const reached = frames.some((f) => f.line_number >= Math.min(clamped.startLine, clamped.endLine)
      && f.line_number <= Math.max(clamped.startLine, clamped.endLine));
    if (code !== source || hasErrors || !hasMain || steps.length === 0 || !reached) {
      void execute('fresh', stdinRef.current, false, clamped);
    }
  };
  const submitInput = (value: string) => {
    const next = `${stdinRef.current}${stdinRef.current && !stdinRef.current.endsWith('\n') ? '\n' : ''}${value}\n`;
    stdinRef.current = next;
    setStdin(next);
    // The re-run replaces the waiting step with the one that reads this value (same index).
    typedInput.current = { index: pb.step - 1, value };
    resumeRun(next, stdinClosed);
  };
  const endInput = () => {
    setStdinClosed(true);
    resumeRun(stdinRef.current, true);
  };
  /**
   * Re-runs the trace on screen with more input: the same target, or the same selection and function
   * inputs it was run with (even if the editor selection changed since).
   */
  const resumeRun = (text: string, eof: boolean) => {
    const run = lastRun.current;
    if (run.kind === 'target') void runTarget(run.target, { stdin: text, eof });
    else void execute('resume', text, eof, run.selection ?? null, run.seeds);
  };

  // Reaching a step that waits for input brings the console forward so the field is visible.
  const waitingForInput = Boolean(step.needsInput) && pb.step === pb.total;
  useEffect(() => {
    if (!waitingForInput) return;
    setLeftTab('console');
    setLeftOpen(true);
  }, [waitingForInput]);
  /** Debugger: run the line the run is stopped before, stop before the next one (a call on it is entered). */
  const goTo = (at: number) => {
    if (!debug) return;
    speech.cancel();
    pb.pause();
    setDebug({ ...debug, at });
    pb.setStep(shownStep(debugPoints, at, activeSteps.length));
  };
  const stepOverLine = () => {
    if (!debug?.stop || pending > debugPoints.length) return;
    goTo(stepOver(debugPoints, pending));
  };
  /** Debugger: back to where the run first stopped, as if it had just been started. */
  const resetDebug = () => {
    if (!debug) return;
    speech.cancel();
    spokenKey.current = null;
    pb.pause();
    setDebug({ ...debug, at: debug.stop || 1 });
    pb.setStep(shownStep(debugPoints, debug.stop || 1, activeSteps.length));
  };
  /** Problems tab: pause on the step where a run-time problem happens. */
  const showProblemStep = (at: number) => {
    speech.cancel();
    pb.pause();
    setSelectionRange(null);
    setDebug(null);
    setJumpTo(at);
  };
  const askWrongResult = (expected: string) => {
    const printed = (steps[steps.length - 1]?.out ?? []).join(' ').slice(0, 160);
    askMentor(`My program runs but the result is wrong. Expected: ${expected.slice(0, 200)}. It printed: ${printed || 'nothing'}. Which line has the logic mistake, and how do I fix it?`);
  };
  const askMentor = (q: string) => { chat.send(q); setLeftTab('mentor'); setLeftOpen(true); };
  /** The student started talking to Alex: stop any voice and pause the animation. */
  const bargeIn = () => { speech.cancel(); pb.pause(); };

  // Keyboard: Cmd/Ctrl+Enter runs, arrows step, space plays.
  const latest = useRef({ run, pb, stepOverLine });
  latest.current = { run, pb, stepOverLine };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = latest.current;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void h.run(); return; }
      // F10 is Step Over, also while the editor has focus.
      if (e.key === 'F10' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); h.stepOverLine(); return; }
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input,textarea,.monaco-editor,[role="slider"],[role="separator"],[contenteditable="true"]')) return;
      if (e.key === 'ArrowRight') h.pb.next();
      else if (e.key === 'ArrowLeft') h.pb.prev();
      else if (e.key === ' ' && !t?.closest('button')) { e.preventDefault(); h.pb.toggle(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Why the selection has no steps: still running, waiting for scanf input, or the lines never run.
  const unreachedMessage = running
    ? 'Running the selected lines...'
    : steps[steps.length - 1]?.needsInput
      ? 'The program is waiting for input in the Console before it reaches these lines'
      : 'These lines did not run. Select code that executes, such as a whole function or a loop';
  const selectionPill: SelectionPill | null = selectionRange
    ? currentProjected
      ? {
          startLine: selectionRange.startLine,
          endLine: selectionRange.endLine,
          passIndex: currentProjected.passIndex,
          totalPasses: currentProjected.totalPasses,
          stepInPass: currentProjected.stepInPass,
          passStepCount: currentProjected.passStepCount,
        }
      : {
          startLine: selectionRange.startLine,
          endLine: selectionRange.endLine,
          passIndex: 0,
          totalPasses: 0,
          stepInPass: 0,
          passStepCount: 0,
          ...(selectionUnreached ? { unreached: true } : { outside: true }),
        }
    : null;

  const program = preset.fileName.replace(/\.c$/, '');
  const leftTabs: DrawerTab[] = [
    { id: 'console', label: 'Console', hint: 'stdout', icon: Terminal, content: (
      <ConsolePane
        step={step}
        finished={pb.step === pb.total && !step.needsInput}
        program={program}
        waiting={waitingForInput}
        sending={sendingInput}
        onSubmitInput={submitInput}
        onEndInput={endInput}
      />
    ) },
    { id: 'stdin', label: 'Input', hint: 'stdin', icon: Keyboard, dot: stdin.trim().length > 0, content: <StdinPane value={stdin} onChange={setStdin} /> },
    {
      id: 'problems',
      label: 'Problems',
      icon: Bug,
      count: { value: toFix.length, tone: problemPrompt?.tone === 'error' ? 'danger' : 'warn' },
      content: (
        <ProblemsPane
          problems={problems}
          checked={tracedCode === buffer || diagnostics.length > 0}
          onGoToLine={(line) => editorRef.current?.goToLine(line)}
          onShowStep={showProblemStep}
          onAsk={askMentor}
          onWrongResult={askWrongResult}
        />
      ),
    },
    {
      id: 'mentor',
      label: 'AI Mentor',
      icon: Sparkles,
      dot: voice,
      content: (
        <MentorPane
          chat={chat}
          voice={voice}
          speaking={speech.speaking}
          onListenStart={bargeIn}
          selectionRange={selectionRange}
          passLabel={passInfo ? `Pass ${passInfo.passIndex}/${passInfo.totalPasses} • Step ${passInfo.stepInPass}/${passInfo.passStepCount}` : null}
        />
      ),
    },
  ];
  const rightTabs: DrawerTab[] = [
    { id: 'memory', label: 'Stack & Heap', icon: MemoryStick, content: <StackHeapView step={step} prev={prev} dimmed={focusing ? dimmedMemory : undefined} /> },
    { id: 'explain', label: 'Step Explainer', icon: Sparkles, content: <StepExplainer step={step} index={Math.max(1, pb.step)} total={Math.max(1, pb.total)} next={next} source={lines[step.line - 1] ?? ''} narration={pb.step > 0 ? lineFor(pb.step - 1) : undefined} ubWarning={activeFrames[pb.step - 1]?.ub_warning} onAsk={askMentor} /> },
  ];

  return (
    <div className="flex h-dvh flex-col bg-obsidian">
      <Navbar
        preset={presetId}
        loadingPreset={loadingPreset}
        fileName={preset.fileName}
        dirty={buffer !== preset.source}
        speaking={speech.speaking}
        onPresetChange={changePreset}
        voice={voice}
        onVoiceChange={setVoice}
        running={running}
        onRun={run}
      />

      <main
        ref={mainRef}
        style={{ '--split': `${(split * 100).toFixed(2)}%` } as CSSProperties}
        className={`flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden ${resizing === 'split' ? 'cursor-col-resize select-none' : ''}`}
      >
        <section
          ref={leftRef}
          className="relative flex h-[78dvh] min-h-[420px] shrink-0 flex-col border-b border-line md:h-auto md:min-h-0 md:min-w-0 md:basis-[var(--split)] md:border-b-0 md:border-r"
        >
          <CodeEditor
            key={`${presetId}:${presetLoads}`}
            ref={editorRef}
            initialSource={preset.source}
            fileName={preset.fileName}
            step={debug && !selectionRange && debug.stop ? { ...step, line: pendingLine, hint: undefined } : step}
            diagnostics={markers}
            problemPrompt={problemPrompt}
            onOpenProblems={openProblems}
            breakpoints={breakpoints}
            onBreakpointsChange={setBreakpoints}
            toolbar={debug && !selectionRange ? (
              <DebugBar
                line={pendingLine}
                finished={debug.stop > 0 && pending > debugPoints.length}
                waiting={Boolean(step.needsInput) && pb.step === pb.total}
                missed={debug.stop === 0}
                onStepOver={stepOverLine}
                onReset={resetDebug}
              />
            ) : undefined}
            statusMessage={notice}
            activeSelection={selectionRange}
            onSelectionChange={handleSelectionChange}
            onUserEdit={onUserEdit}
            onRunTarget={(target) => { void runTarget(target); }}
            scope={step.frames[step.frames.length - 1]?.fn || 'main'}
            className="min-h-0 flex-1"
          />
          {seedRequest && (
            <SeedPopover
              key={`${seedRequest.function}:${seedRequest.selection ? 'selection' : 'target'}`}
              request={seedRequest}
              busy={running}
              initial={seedRequest.initial}
              onSubmit={(values) => submitSeeds(values)}
              onClose={() => setSeedRequest(null)}
            />
          )}
          {leftOpen && (
            <ResizeHandle
              axis="y" container={leftRef} value={leftDrawer} min={0.15} max={0.75}
              onChange={setLeftDrawer} onDraggingChange={(on) => setResizing(on ? 'left' : null)}
              label="Resize console panel" className="-my-[3px]"
            />
          )}
          <TabbedDrawer
            tabs={leftTabs} value={leftTab} onValueChange={setLeftTab} open={leftOpen} onOpenChange={setLeftOpen}
            basis={`${(leftDrawer * 100).toFixed(2)}%`} resizing={resizing === 'left'}
          />
        </section>

        <ResizeHandle
          axis="x" container={mainRef} value={split} min={0.28} max={0.72}
          onChange={setSplit} onDraggingChange={(on) => setResizing(on ? 'split' : null)}
          label="Resize editor and canvas" className="hidden md:block"
        />

        <section ref={rightRef} className="flex h-[85dvh] min-h-[460px] shrink-0 flex-col md:h-auto md:min-h-0 md:min-w-0 md:flex-1 md:shrink">
          <div ref={stageRef} className={cn('cc-stage relative flex min-h-0 flex-1 flex-col', resizing === 'calls' && 'cursor-row-resize select-none')}>
            {seeded && !selectionUnreached && (
              <SeedBanner info={seeded.info} onCustomize={customizeSeeds} onDismiss={() => setSeeded(null)} />
            )}
            {callsLayout === 'full' ? (
              <RecursionStage frames={stageFrames} tree={callTree} index={pb.step} speed={pb.speed} view={view} onViewChange={setView} />
            ) : (
              <div className="min-h-0 flex-1">
                {listFrames ? (
                  <ListStage
                    frames={listFrames}
                    steps={steps}
                    index={pb.step}
                    speed={pb.speed}
                    onBusyChange={setHold}
                    view={view}
                    onViewChange={setView}
                  />
                ) : (
                  <UniversalStage
                    frames={stageFrames}
                    scenes={scenes}
                    index={pb.step}
                    speed={pb.speed}
                    view={view}
                    onViewChange={setView}
                    emptyMessage={selectionUnreached ? unreachedMessage : null}
                    onExplainUb={explainUb}
                    expanded={expanded}
                    onToggleFold={toggleFold}
                  />
                )}
              </div>
            )}
            {callsLayout === 'dock' && (
              <RecursionDock
                frames={stageFrames}
                tree={callTree}
                index={pb.step}
                speed={pb.speed}
                open={callsOpen}
                onOpenChange={setCallsOpen}
                height={callsDock}
                onHeightChange={setCallsDock}
                container={stageRef}
                resizing={resizing === 'calls'}
                onResizingChange={(on) => setResizing(on ? 'calls' : null)}
              />
            )}
          </div>
          {rightOpen && (
            <ResizeHandle
              axis="y" container={rightRef} value={rightDrawer} min={0.15} max={0.75}
              onChange={setRightDrawer} onDraggingChange={(on) => setResizing(on ? 'right' : null)}
              label="Resize inspector panel" className="-my-[3px]"
            />
          )}
          <TabbedDrawer
            tabs={rightTabs} value={rightTab} onValueChange={setRightTab} open={rightOpen} onOpenChange={setRightOpen}
            basis={`${(rightDrawer * 100).toFixed(2)}%`} resizing={resizing === 'right'}
          />
        </section>
      </main>

      <PlaybackBar
        pb={pb}
        title={selectionUnreached ? 'No steps in selected range' : step.title}
        line={selectionUnreached ? (selectionRange?.startLine ?? step.line) : step.line}
        selectionPill={selectionPill}
        onClearSelection={() => handleSelectionChange(null)}
        fullRun={fullRun}
        onToggleFullRun={() => setFullRun((on) => !on)}
      />
    </div>
  );
}
