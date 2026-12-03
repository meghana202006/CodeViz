'use client';
import { Keyboard, MemoryStick, Sparkles, Terminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CodeEditor, type CodeEditorHandle } from '@/components/editor/CodeEditor';
import { StackHeapView } from '@/components/inspector/StackHeapView';
import { StepExplainer } from '@/components/inspector/StepExplainer';
import { Navbar } from '@/components/layout/Navbar';
import { PlaybackBar } from '@/components/layout/PlaybackBar';
import { TabbedDrawer, type DrawerTab } from '@/components/layout/TabbedDrawer';
import { ConsolePane } from '@/components/terminal/ConsolePane';
import { MentorPane } from '@/components/terminal/MentorPane';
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
import type { Diagnostic, PresetId, ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useLiveTrace } from '@/src/hooks/useLiveTrace';
import { requestTrace } from '@/src/utils/runTrace';
import { buildListFrames, isListTrace } from '@/src/utils/listModel';
import { buildScenes, isPureListTrace, type StructureKind } from '@/src/renderer/scene';
import { buildCallTree } from '@/src/renderer/callTree';
import { useNarrationScript } from '@/hooks/useNarrationScript';
import { prefetchSpeech } from '@/lib/speechAudio';
import { describeChanges, inputReadLine } from '@/src/utils/stepFacts';
import { stepToFrame } from '@/src/utils/stepFrames';

const NO_BREAKPOINTS: number[] = [];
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
  buckets: 'Adjacency list / hash table',
  graph: 'Graph',
};

type Resizing = null | 'split' | 'left' | 'right' | 'calls';

export function Workbench() {
  const [preset, setPreset] = useState<Preset>(() => getCuratedPreset('linked-list'));
  const presetId = preset.id;
  const [steps, setSteps] = useState(preset.steps);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  /** Source that produced the steps on screen (drives the explainer's code line). */
  const [source, setSource] = useState(preset.source);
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
  // With voice on, each step waits for its narration to finish, then advances after a short gap.
  const pb = usePlayback(steps.length, 1, { holding: voice && speech.speaking, gapMs: voice ? VOICE_GAP_MS : undefined });
  const getStdin = useCallback(() => stdinRef.current, []);
  const { schedule, invalidate, commit } = useLiveTrace({
    initialSource: preset.source,
    steps,
    stepIndex: pb.step,
    setSteps,
    setStep: pb.setStep,
    setDiagnostics,
    setNotice,
    onApplied: setSource,
    holdRef: runHoldRef,
    getStdin,
  });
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

  const step = steps[pb.step - 1] || steps[0];
  const prev = steps[pb.step - 2];
  const next = steps[pb.step];
  // Canonical address-keyed frames: from the tracer when present, adapted from samples otherwise.
  const frames = useMemo(() => steps.map((item, i) => item.frame ?? stepToFrame(item, i)), [steps]);
  const scenes = useMemo(() => buildScenes(frames, view), [frames, view]);
  // Pure singly linked lists keep the three-beat choreography stage in Auto mode.
  const listFrames = useMemo(
    () => (view === 'auto' && isListTrace(steps) && isPureListTrace(frames, scenes) ? buildListFrames(steps) : null),
    [steps, view, frames, scenes],
  );
  const { setHold } = pb;
  // The function-call tree: shown on its own for pure recursion (fib, factorial), under the memory
  // view when recursion also builds structures (recursive BST insert), and always in the Calls view.
  const callTree = useMemo(() => buildCallTree(frames), [frames]);
  const hasMemory = useMemo(() => frames.some((frame) => frame.nodes.length > 0), [frames]);
  const callsLayout: 'off' | 'full' | 'dock' = view === 'calls'
    ? 'full'
    : view === 'auto' && callTree.recursive ? (hasMemory ? 'dock' : 'full') : 'off';
  const structures = useMemo(
    () => [...new Set((scenes[pb.step - 1]?.structures ?? []).map((item) => STRUCTURE_NAMES[item.kind]))],
    [scenes, pb.step],
  );
  const { speak } = speech;
  const speakMentor = useCallback((text: string) => speak(text, { lane: 'mentor' }), [speak]);
  const chat = useMentorChat(
    { step, index: pb.step, total: pb.total, code: source, frame: frames[pb.step - 1], previousFrame: frames[pb.step - 2], structures },
    speakMentor,
  );

  // With voice on, Alex narrates every step (autoplay and by hand) with a Gemini-written line,
  // at the playback speed, and the player waits for the line to finish.
  const { textFor, lineFor } = useNarrationScript(steps, frames, source, structures, voice);
  const speedRef = useRef(pb.speed);
  speedRef.current = pb.speed;
  /** The value just typed at scanf, and the step index that will consume it after the re-run. */
  const typedInput = useRef<{ index: number; value: string } | null>(null);
  /** The step line last narrated, so a rebuilt trace (live re-trace, same step) does not restart it. */
  const spokenKey = useRef<string | null>(null);
  useEffect(() => {
    if (!voice) { spokenKey.current = null; return; }
    const index = pb.step - 1;
    const current = steps[index];
    if (!current) return;
    // Waiting at scanf: stay quiet and let the student type; the console field says what to do.
    if (current.needsInput) return;
    const key = `${index}|${current.line}|${current.title}|${current.detail}`;
    if (key === spokenKey.current && typedInput.current?.index !== index) return;
    spokenKey.current = key;
    // The step that consumed the typed value: say it straight away instead of a generic line.
    const typed = typedInput.current;
    if (typed && typed.index === index) {
      typedInput.current = null;
      speak(inputReadLine(typed.value, describeChanges(frames[index], frames[index - 1])), { rate: speedRef.current });
    } else {
      speak(textFor(index, `${current.title}. ${current.detail}`), { rate: speedRef.current });
    }
    // Generate the next lines' audio while this one plays, so playback does not stall.
    for (const ahead of [index + 1, index + 2]) {
      const upcoming = steps[ahead];
      if (upcoming && !upcoming.needsInput) void textFor(ahead, `${upcoming.title}. ${upcoming.detail}`).then((text) => prefetchSpeech(text));
    }
  }, [pb.step, voice, steps, frames, textFor, speak]);

  /** The sample being fetched (generated samples load their trace on demand). */
  const [loadingPreset, setLoadingPreset] = useState<PresetId | null>(null);
  const presetTicket = useRef(0);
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
    invalidate();
    commit(sample.source);
    setPreset(sample);
    setSteps(sample.steps);
    setSource(sample.source);
    setBuffer(sample.source);
    setDiagnostics([]);
    setNotice(null);
    setView(sample.view);
    pb.pause();
    pb.setStep(1);
  };
  const onUserEdit = useCallback((code: string) => {
    setBuffer(code);
    setDiagnostics((current) => (current.length ? [] : current));
    setNotice((current) => (current ? null : current));
    schedule(code);
  }, [schedule]);
  /** "End input" (EOF) was pressed for this run: reads past the end of stdin return EOF. */
  const [stdinClosed, setStdinClosed] = useState(false);
  const [sendingInput, setSendingInput] = useState(false);

  /**
   * Traces the editor's code. 'fresh' starts playback from step 1; 'resume' re-runs with more
   * input after a scanf pause and keeps playing from the step the learner is on (the trace is
   * deterministic, so every earlier step is identical).
   */
  const execute = async (mode: 'fresh' | 'resume', stdinText: string, eof: boolean) => {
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
      const data = await requestTrace(code, undefined, stdinText, preset.fileName, eof);
      if (data.success) {
        commit(code);
        setSteps(data.trace);
        setDiagnostics(data.diagnostics);
        // Crashes and step limits still produce a trace; say what stopped it.
        if (data.error) setNotice(data.error);
        if (mode === 'fresh') pb.restart();
        // The waiting step is replaced by the read completing, so resume on that same index.
        else { pb.setStep(Math.min(resumeAt, data.trace.length)); pb.play(); }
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
  const run = async () => {
    if (running) return;
    setStdinClosed(false);
    await execute('fresh', stdinRef.current, false);
  };
  const submitInput = (value: string) => {
    const next = `${stdinRef.current}${stdinRef.current && !stdinRef.current.endsWith('\n') ? '\n' : ''}${value}\n`;
    stdinRef.current = next;
    setStdin(next);
    // The re-run replaces the waiting step with the one that reads this value (same index).
    typedInput.current = { index: pb.step - 1, value };
    void execute('resume', next, stdinClosed);
  };
  const endInput = () => {
    setStdinClosed(true);
    void execute('resume', stdinRef.current, true);
  };

  // Reaching a step that waits for input brings the console forward so the field is visible.
  const waitingForInput = Boolean(step.needsInput) && pb.step === pb.total;
  useEffect(() => {
    if (!waitingForInput) return;
    setLeftTab('console');
    setLeftOpen(true);
  }, [waitingForInput]);
  const askMentor = (q: string) => { chat.send(q); setLeftTab('mentor'); setLeftOpen(true); };
  /** The student started talking to Alex: stop any voice and pause the animation. */
  const bargeIn = () => { speech.cancel(); pb.pause(); };

  // Keyboard: Cmd/Ctrl+Enter runs, arrows step, space plays.
  const latest = useRef({ run, pb });
  latest.current = { run, pb };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = latest.current;
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void h.run(); return; }
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input,textarea,.monaco-editor,[role="slider"],[role="separator"],[contenteditable="true"]')) return;
      if (e.key === 'ArrowRight') h.pb.next();
      else if (e.key === 'ArrowLeft') h.pb.prev();
      else if (e.key === ' ' && !t?.closest('button')) { e.preventDefault(); h.pb.toggle(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
    { id: 'mentor', label: 'AI Mentor', icon: Sparkles, dot: voice, content: <MentorPane chat={chat} voice={voice} speaking={speech.speaking} onListenStart={bargeIn} /> },
  ];
  const rightTabs: DrawerTab[] = [
    { id: 'memory', label: 'Stack & Heap', icon: MemoryStick, content: <StackHeapView step={step} prev={prev} /> },
    { id: 'explain', label: 'Step Explainer', icon: Sparkles, content: <StepExplainer step={step} index={pb.step} total={pb.total} next={next} source={lines[step.line - 1] ?? ''} narration={lineFor(pb.step - 1)} onAsk={askMentor} /> },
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
          className="flex h-[78dvh] min-h-[420px] shrink-0 flex-col border-b border-line md:h-auto md:min-h-0 md:min-w-0 md:basis-[var(--split)] md:border-b-0 md:border-r"
        >
          <CodeEditor
            key={presetId}
            ref={editorRef}
            initialSource={preset.source}
            fileName={preset.fileName}
            step={step}
            diagnostics={diagnostics}
            breakpoints={NO_BREAKPOINTS}
            statusMessage={notice}
            onUserEdit={onUserEdit}
            scope={step.frames[step.frames.length - 1]?.fn || 'main'}
            className="min-h-0 flex-1"
          />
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
          <div ref={stageRef} className={cn('flex min-h-0 flex-1 flex-col', resizing === 'calls' && 'cursor-row-resize select-none')}>
            {callsLayout === 'full' ? (
              <RecursionStage frames={frames} tree={callTree} index={pb.step} speed={pb.speed} view={view} onViewChange={setView} />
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
                  <UniversalStage frames={frames} scenes={scenes} index={pb.step} speed={pb.speed} view={view} onViewChange={setView} />
                )}
              </div>
            )}
            {callsLayout === 'dock' && (
              <RecursionDock
                frames={frames}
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

      <PlaybackBar pb={pb} title={step.title} line={step.line} />
    </div>
  );
}
