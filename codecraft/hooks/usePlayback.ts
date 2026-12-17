import { useCallback, useEffect, useState } from 'react';

export type PlaybackVoice = {
  /** The tutor's voice is speaking (or loading) a line; autoplay waits for it to finish. */
  holding?: boolean;
  /** Pause after each step at 1×. With voice on the narration sets the pace, so this is only the gap after a line. */
  gapMs?: number;
  /**
   * Visualize Selection: play only steps `from..to` (1-based, inclusive) of the full trace. The steps
   * before `from` are still the canvas the window starts from; controls never leave the window.
   */
  window?: { from: number; to: number } | null;
};

export function usePlayback(total: number, initialStep = 1, voice: PlaybackVoice = {}) {
  const voiceHold = Boolean(voice.holding);
  const gapMs = voice.gapMs ?? 1000;
  const min = total <= 0 ? 0 : Math.min(total, Math.max(1, voice.window?.from ?? 1));
  const max = total <= 0 ? 0 : Math.max(min, Math.min(total, voice.window?.to ?? total));
  const clamp = useCallback((n: number) => (total <= 0 ? 0 : Math.min(max, Math.max(min, Math.round(n)))), [total, min, max]);
  const [step, setStepRaw] = useState(() => (total <= 0 ? 0 : Math.min(total, Math.max(1, initialStep))));
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  /** Set by a stage while it plays a multi-beat animation; autoplay waits instead of skipping it. */
  const [hold, setHold] = useState(false);

  const effectiveStep = clamp(step);
  const setStep = useCallback((n: number) => setStepRaw(clamp(n)), [clamp]);

  // One timeout per step (not an interval), so a held step resumes with a full pause after it.
  useEffect(() => {
    if (!playing || hold || voiceHold || total <= 0 || effectiveStep >= max) return;
    const id = setTimeout(() => setStepRaw((s) => Math.min(max, s + 1)), gapMs / speed);
    return () => clearTimeout(id);
  }, [playing, hold, voiceHold, effectiveStep, speed, total, max, gapMs]);

  useEffect(() => {
    if (playing && (total <= 0 || effectiveStep >= max)) setPlaying(false);
  }, [playing, effectiveStep, total, max]);

  // A patched trace, a selection projection or a new window can leave the step outside the range:
  // snap into it (a new selection window starts at its first step).
  useEffect(() => {
    setStepRaw((current) => (total <= 0 ? 0 : Math.min(max, Math.max(min, current))));
  }, [total, min, max]);

  return {
    step: effectiveStep, speed, playing, total, hold,
    /** First and last step playback may visit (the selection window, else 1..total). */
    min, max,
    setStep, setSpeed, setHold,
    next: () => setStep(effectiveStep + 1),
    prev: () => setStep(effectiveStep - 1),
    first: () => setStep(min),
    last: () => setStep(max),
    pause: () => setPlaying(false),
    play: () => { if (total > 0) setPlaying(true); },
    toggle: () => {
      if (total <= 0) return;
      if (!playing && effectiveStep >= max) setStepRaw(min);
      setPlaying((p) => !p);
    },
    restart: () => {
      if (total <= 0) { setStepRaw(0); setPlaying(false); return; }
      setStepRaw(min);
      setPlaying(true);
    },
  };
}
export type Playback = ReturnType<typeof usePlayback>;
