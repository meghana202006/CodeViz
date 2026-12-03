import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Speech-to-text for talking to Alex, using the browser's speech recognition (Chrome and Edge).
 * Shows what it hears while you talk (`interim`) and hands the final sentence to `onFinal`.
 */

type Alternative = { transcript: string };
type RecognitionResult = { isFinal: boolean; 0: Alternative };
type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };

type BrowserRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

type RecognitionCtor = new () => BrowserRecognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const host = window as Window & { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null;
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it in the browser, or type instead.',
  'service-not-allowed': 'Speech recognition is not allowed here. Type your question instead.',
  'no-speech': "I didn't hear anything. Tap the mic and try again.",
  'audio-capture': 'No microphone was found. Type your question instead.',
  network: 'Speech recognition needs an internet connection.',
};

export function useListening(onFinal: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [supported, setSupported] = useState(false);
  const recognition = useRef<BrowserRecognition | null>(null);
  const latest = useRef(onFinal);
  latest.current = onFinal;

  useEffect(() => {
    setSupported(recognitionCtor() !== null);
    return () => recognition.current?.abort();
  }, []);

  const stop = useCallback(() => recognition.current?.stop(), []);

  const start = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError('This browser has no speech recognition. Use Chrome or Edge, or type instead.');
      return;
    }
    recognition.current?.abort();
    const mine = new Ctor();
    mine.continuous = false;
    mine.interimResults = true;
    mine.lang = 'en-US';
    let finalText = '';
    mine.onresult = (event) => {
      let heard = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else heard += result[0].transcript;
      }
      setInterim((finalText + heard).trim());
    };
    mine.onerror = (event) => {
      if (event.error !== 'aborted') setError(ERRORS[event.error] ?? 'Listening stopped. Try again, or type instead.');
    };
    mine.onend = () => {
      if (recognition.current === mine) recognition.current = null;
      setListening(false);
      setInterim('');
      const text = finalText.trim();
      if (text) latest.current(text);
    };
    recognition.current = mine;
    setError(null);
    setInterim('');
    setListening(true);
    try {
      mine.start();
    } catch {
      recognition.current = null;
      setListening(false);
      setError('The microphone could not start. Type your question instead.');
    }
  }, []);

  return { listening, interim, error, supported, start, stop };
}
