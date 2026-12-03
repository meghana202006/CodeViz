import { useCallback, useEffect, useState } from 'react';

export type PlaybackVoice = {
  /** The tutor's voice is speaking (or loading) a line; autoplay waits for it to finish. */
  holding?: boolean;
  /** Pause after each step at 1×. With voice on the narration sets the pace, so this is only the gap after a line. */
  gapMs?: number;
};

export function usePlayback(total: number, initialStep = 1, voice: PlaybackVoice = {}) {
  const voiceHold = Boolean(voice.holding);
  const gapMs = voice.gapMs ?? 1000;
  const [step, setStepRaw] = useState(initialStep);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  /** Set by a stage while it plays a multi-beat animation; autoplay waits instead of skipping it. */
  const [hold, setHold] = useState(false);

  const setStep = useCallback((n: number) => setStepRaw(Math.min(total, Math.max(1, Math.round(n)))), [total]);

  // One timeout per step (not an interval), so a held step resumes with a full pause after it.
  useEffect(() => {
    if (!playing || hold || voiceHold || step >= total) return;
    const id = setTimeout(() => setStepRaw((s) => Math.min(total, s + 1)), gapMs / speed);
    return () => clearTimeout(id);
  }, [playing, hold, voiceHold, step, speed, total, gapMs]);

  useEffect(() => {
    if (playing && step >= total) setPlaying(false);
  }, [playing, step, total]);

  // A patched trace can be shorter than the step the user was on.
  useEffect(() => {
    setStepRaw((current) => Math.min(total, Math.max(1, current)));
  }, [total]);

  return {
    step, speed, playing, total, hold,
    setStep, setSpeed, setHold,
    next: () => setStep(step + 1),
    prev: () => setStep(step - 1),
    first: () => setStep(1),
    last: () => setStep(total),
    pause: () => setPlaying(false),
    play: () => setPlaying(true),
    toggle: () => {
      if (!playing && step >= total) setStepRaw(1);
      setPlaying((p) => !p);
    },
    restart: () => { setStepRaw(1); setPlaying(true); },
  };
}
export type Playback = ReturnType<typeof usePlayback>;
