'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { Diagnostic, Step } from '@/lib/types';
import { GLIDE_MS } from '@/src/utils/motionEase';
import { requestTrace } from '@/src/utils/runTrace';
import { patchExecution } from '@/src/utils/tracePatch';

/** Wait for a pause in typing before paying for a gcc/gdb pass. */
const DEBOUNCE_MS = 480;

type Options = {
  /** Source that produced the steps currently on the canvas. */
  initialSource: string;
  steps: Step[];
  stepIndex: number;
  setSteps: (steps: Step[]) => void;
  setStep: (index: number) => void;
  setDiagnostics: (diagnostics: Diagnostic[]) => void;
  setNotice: (notice: string | null) => void;
  /** Source that should drive the explainer once a compile is accepted. */
  onApplied?: (code: string) => void;
  /** Set while an explicit Run Trace owns the timeline. */
  holdRef: { current: boolean };
  /** Program input sent with each background compile. */
  getStdin: () => string;
};

/**
 * Recompiles the editor buffer in the background and patches the active timeline.
 * In-flight requests are cancelled with AbortController so a slow trace cannot
 * overwrite a newer edit. The canvas swap waits out the current glide.
 */
export function useLiveTrace(options: Options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const baselineRef = useRef(options.initialSource);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<number | null>(null);
  const applyRef = useRef<number | null>(null);
  const generation = useRef(0);
  const movedAt = useRef(0);
  const seenStep = useRef(options.stepIndex);

  if (seenStep.current !== options.stepIndex) {
    seenStep.current = options.stepIndex;
    movedAt.current = performance.now();
  }

  const clearApply = () => {
    if (applyRef.current !== null) {
      window.clearTimeout(applyRef.current);
      applyRef.current = null;
    }
  };

  const invalidate = useCallback(() => {
    generation.current += 1;
    abortRef.current?.abort();
    clearApply();
  }, []);

  const compileRef = useRef<(code: string) => void>(() => {});
  compileRef.current = (code: string) => {
    const latest = optionsRef.current;
    if (latest.holdRef.current) {
      debounceRef.current = window.setTimeout(() => compileRef.current(code), 200);
      return;
    }
    if (code === baselineRef.current) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const ticket = ++generation.current;

    void requestTrace(code, controller.signal, latest.getStdin()).then((result) => {
      if (ticket !== generation.current || result.aborted) return;

      const deliver = () => {
        if (ticket !== generation.current) return;
        const now = optionsRef.current;
        if (now.holdRef.current) {
          applyRef.current = window.setTimeout(deliver, 200);
          return;
        }
        const sinceMove = performance.now() - movedAt.current;
        if (sinceMove < GLIDE_MS) {
          applyRef.current = window.setTimeout(deliver, GLIDE_MS - sinceMove);
          return;
        }
        try {
          if (!result.success) {
            now.setDiagnostics(result.diagnostics);
            now.setNotice(result.error ?? 'The program did not produce a trace.');
            return;
          }
          const patched = patchExecution({
            previous: now.steps,
            next: result.trace,
            index: now.stepIndex,
            before: baselineRef.current,
            after: code,
          });
          baselineRef.current = code;
          now.onApplied?.(code);
          now.setDiagnostics(result.diagnostics);
          now.setNotice(result.error ?? null);
          if (patched.mode === 'keep') return;
          now.setSteps(patched.steps);
          if (patched.index !== now.stepIndex) now.setStep(patched.index);
        } catch {
          now.setNotice('The updated trace could not be applied.');
        }
      };

      clearApply();
      deliver();
    });
  };

  useEffect(() => () => {
    generation.current += 1;
    abortRef.current?.abort();
    clearApply();
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
  }, []);

  const schedule = useCallback((code: string) => {
    invalidate();
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      compileRef.current(code);
    }, DEBOUNCE_MS);
  }, [invalidate]);

  const commit = useCallback((code: string) => {
    baselineRef.current = code;
  }, []);

  return { schedule, invalidate, commit };
}
