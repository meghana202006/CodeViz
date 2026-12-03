import { useCallback, useEffect, useRef, useState } from 'react';
import { GEMINI_NARRATION, fetchSpeechAudio, usesGeminiVoice, type SpeechLane } from '@/lib/speechAudio';
import { sentences, speakable } from '@/src/utils/speakable';
import { pickVoice } from '@/src/utils/voicePick';

export type SpeakOptions = {
  /** Playback speed multiplier (the animation speed), 0.5–2; the voice keeps its pitch. */
  rate?: number;
  /** "mentor" replies are split so the first sentence plays while the rest is generated. */
  lane?: SpeechLane;
};

/** How long to wait for Gemini audio before using the browser voice. */
const AUDIO_WAIT_MS: Record<SpeechLane, number> = { trace: 7_000, mentor: 12_000 };

const clampRate = (rate: number | undefined) => Math.min(2, Math.max(0.5, rate ?? 1));

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(fallback), ms);
    void promise.then((value) => {
      window.clearTimeout(timer);
      resolve(value);
    });
  });
}

function chunk(text: string, lane: SpeechLane): string[] {
  // Splitting costs a second Gemini clip; only worth it when the quota allows narration too.
  if (lane !== 'mentor' || !GEMINI_NARRATION) return [text];
  const list = sentences(text);
  return list.length <= 1 ? [text] : [list[0], list.slice(1).join(' ')];
}

/**
 * The tutor's voice for the AI voice toggle. Alex's replies use Gemini speech (/api/tts); step
 * narration uses the most natural browser voice (Gemini too when NEXT_PUBLIC_GEMINI_NARRATION=on).
 * Both play at the animation speed, and Gemini falls back to the browser voice. A new line always replaces the current one
 * (barge-in), and turning voice off stops speech. `speaking` is true from the moment a line is
 * requested until it ends, so playback can wait for the voice instead of talking over it.
 */
export function useSpeech(enabled: boolean) {
  const [speaking, setSpeaking] = useState(false);
  const [supported, setSupported] = useState(false);
  const ticket = useRef(0);
  const audio = useRef<HTMLAudioElement | null>(null);
  const utterances = useRef<SpeechSynthesisUtterance | null>(null);
  /** The most natural browser voice; browsers load their voice list asynchronously. */
  const browserVoice = useRef<SpeechSynthesisVoice | undefined>(undefined);

  useEffect(() => {
    setSupported(typeof window !== 'undefined' && (typeof Audio !== 'undefined' || 'speechSynthesis' in window));
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const choose = () => { browserVoice.current = pickVoice(window.speechSynthesis.getVoices()); };
    choose();
    window.speechSynthesis.addEventListener('voiceschanged', choose);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', choose);
  }, []);

  const stopSound = useCallback(() => {
    if (audio.current) {
      audio.current.onended = null;
      audio.current.onerror = null;
      audio.current.pause();
      audio.current = null;
    }
    utterances.current = null;
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }, []);

  const cancel = useCallback(() => {
    ticket.current += 1;
    if (typeof window !== 'undefined') stopSound();
    setSpeaking(false);
  }, [stopSound]);

  const speak = useCallback((text: string | Promise<string>, options: SpeakOptions = {}) => {
    if (!enabled || typeof window === 'undefined') return;
    const mine = ++ticket.current;
    const lane = options.lane ?? 'trace';
    const rate = clampRate(options.rate);
    stopSound();
    setSpeaking(true);

    /**
     * Speaks one piece with the browser voice. Each call owns its timers and settles once, so the
     * `interrupted` error of a line that was just cancelled can never end (or un-watch) the next one.
     */
    const browserSayOne = (part: string) => new Promise<void>((resolve) => {
      if (!('speechSynthesis' in window)) { resolve(); return; }
      const synth = window.speechSynthesis;
      let settled = false;
      let timer = 0;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (utterances.current === utterance) utterances.current = null;
        resolve();
      };
      const utterance = new SpeechSynthesisUtterance(part);
      const chosen = browserVoice.current;
      if (chosen) utterance.voice = chosen;
      // Neural voices already sound natural at 1×; a touch slower reads as calmer and more human.
      utterance.rate = 0.97 * rate;
      utterance.lang = chosen?.lang ?? 'en-US';
      utterance.onend = finish;
      utterance.onerror = finish;
      // Watchdog: a system with no voices never starts; once started, allow a generous reading time
      // (cutting it short let the player advance and cancel the line mid-sentence).
      utterance.onstart = () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(finish, Math.min(30_000, (3_000 + part.length * 110) / rate));
      };
      timer = window.setTimeout(finish, 4_000);
      // Chrome drops the callbacks of an utterance that was garbage-collected; keep it referenced.
      utterances.current = utterance;
      // Chrome can be left paused, and silently drops a speak() issued right after cancel().
      synth.resume();
      if (synth.speaking || synth.pending) {
        synth.cancel();
        window.setTimeout(() => { if (mine === ticket.current && !settled) synth.speak(utterance); }, 60);
      } else {
        synth.speak(utterance);
      }
    });

    /** Long text is spoken a sentence at a time: Chrome stops long utterances after ~15 s. */
    const browserSay = async (part: string) => {
      // The browser voice would spell out `->`, `==` and hex addresses symbol by symbol.
      for (const piece of sentences(speakable(part))) {
        if (mine !== ticket.current) return;
        await browserSayOne(piece);
      }
    };

    const playClip = (url: string, part: string) => new Promise<void>((resolve) => {
      let settled = false;
      let started = false;
      let timer = 0;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve();
      };
      // A clip that fails before it plays is read by the browser voice; one that already played
      // part of the line just ends (falling back would say the whole line twice).
      const fallback = () => {
        if (settled) return;
        window.clearTimeout(timer);
        if (started) { finish(); return; }
        settled = true;
        if (audio.current === clip) audio.current = null;
        void browserSay(part).then(resolve);
      };
      const clip = new Audio(url);
      clip.playbackRate = rate;
      clip.preservesPitch = true;
      clip.onplaying = () => { started = true; };
      clip.onended = finish;
      clip.onerror = fallback;
      clip.onloadedmetadata = () => {
        window.clearTimeout(timer);
        if (Number.isFinite(clip.duration)) timer = window.setTimeout(finish, (clip.duration / rate) * 1000 + 1_500);
      };
      timer = window.setTimeout(fallback, 5_000);
      audio.current = clip;
      clip.play().catch(fallback);
    });

    void Promise.resolve(text).then(async (raw) => {
      if (mine !== ticket.current) return;
      const clean = raw.replace(/[`*_#]/g, '').trim();
      const parts = clean ? chunk(clean, lane) : [];
      const urls = parts.map((part) => (usesGeminiVoice(lane) ? fetchSpeechAudio(part, lane) : Promise.resolve(null)));
      for (let i = 0; i < parts.length; i++) {
        const url = await withTimeout(urls[i], AUDIO_WAIT_MS[lane], null);
        if (mine !== ticket.current) return;
        if (url) await playClip(url, parts[i]);
        else await browserSay(parts[i]);
        if (mine !== ticket.current) return;
      }
      audio.current = null;
      setSpeaking(false);
    });
  }, [enabled, stopSound]);

  useEffect(() => {
    if (!enabled) cancel();
  }, [enabled, cancel]);

  useEffect(() => cancel, [cancel]);

  return { speaking, supported, speak, cancel };
}
export type Speech = ReturnType<typeof useSpeech>;
