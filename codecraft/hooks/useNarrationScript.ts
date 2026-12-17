import { useCallback, useRef, useState } from 'react';
import type { TraceFrame } from '@/lib/trace';
import type { SelectionRange, Step } from '@/lib/types';
import { describeChanges } from '@/src/utils/stepFacts';
import type { ProjectedFrame } from '@/src/utils/stepFrames';

/**
 * Human narration lines for a trace, written by Gemini (/api/narrate) in windows of 16 steps
 * ahead of playback. Lines are kept per trace (the steps array), so a new run starts fresh.
 * When Gemini is unavailable the step's own title and detail are read instead.
 * Indexes are 0-based (step 1 is index 0).
 */

const WINDOW = 16;
const WAIT_MS = 2_500;

type Script = { lines: Map<number, string>; windows: Map<number, Promise<void>> };

export function useNarrationScript(
  steps: Step[],
  frames: TraceFrame[],
  code: string,
  structures: string[],
  enabled: boolean,
  selectionRange?: SelectionRange | null,
) {
  const scripts = useRef(new WeakMap<Step[], Script>());
  const [, setVersion] = useState(0);
  const latest = useRef({ frames, code, structures, selectionRange });
  latest.current = { frames, code, structures, selectionRange };

  const scriptFor = useCallback((list: Step[]) => {
    let script = scripts.current.get(list);
    if (!script) {
      script = { lines: new Map(), windows: new Map() };
      scripts.current.set(list, script);
    }
    return script;
  }, []);

  const loadWindow = useCallback((list: Step[], index: number) => {
    const script = scriptFor(list);
    const start = Math.floor(index / WINDOW) * WINDOW;
    const existing = script.windows.get(start);
    if (existing) return existing;
    const { frames: allFrames, code: source, structures: kinds, selectionRange: activeSelection } = latest.current;
    const lines = source.split('\n');
    const body = {
      code: source,
      structures: kinds,
      ...(activeSelection ? { selectionRange: activeSelection, selectedText: activeSelection.selectedText } : {}),
      steps: list.slice(start, start + WINDOW).map((step, offset) => {
        const at = start + offset;
        const frame = allFrames[at] as ProjectedFrame | undefined;
        return {
          index: at,
          line: step.line,
          source: (lines[step.line - 1] ?? '').trim(),
          event: frame?.event ?? '',
          title: step.title,
          facts: [step.detail, ...describeChanges(frame, allFrames[at - 1])].filter(Boolean).slice(0, 8),
          ...(typeof frame?.passIndex === 'number' ? { passIndex: frame.passIndex, totalPasses: frame.totalPasses } : {}),
        };
      }),
    };
    const pending = fetch('/api/narrate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((response) => (response.ok ? (response.json() as Promise<{ lines?: Record<string, string> }>) : null))
      .then((payload) => {
        for (const [key, text] of Object.entries(payload?.lines ?? {})) script.lines.set(Number(key), text);
        if (payload?.lines) setVersion((version) => version + 1);
      })
      .catch(() => undefined);
    script.windows.set(start, pending);
    return pending;
  }, [scriptFor]);

  /** The human line for a step if it is already written. */
  const lineFor = useCallback(
    (index: number): string | undefined => (enabled ? scripts.current.get(steps)?.lines.get(index) : undefined),
    [enabled, steps],
  );

  /** Resolves to the line to speak: Gemini's line, or the fallback after a short wait. */
  const textFor = useCallback((index: number, fallback: string): Promise<string> => {
    if (!enabled || !steps[index]) return Promise.resolve(fallback);
    const script = scriptFor(steps);
    // Keep the next window coming before playback reaches it.
    if (index % WINDOW >= WINDOW - 6 && index + WINDOW < steps.length + WINDOW) void loadWindow(steps, index + WINDOW);
    const known = script.lines.get(index);
    if (known) return Promise.resolve(known);
    const ready = loadWindow(steps, index).then(() => script.lines.get(index) ?? fallback);
    const timeout = new Promise<string>((resolve) => window.setTimeout(() => resolve(script.lines.get(index) ?? fallback), WAIT_MS));
    return Promise.race([ready, timeout]);
  }, [enabled, loadWindow, scriptFor, steps]);

  return { lineFor, textFor };
}
