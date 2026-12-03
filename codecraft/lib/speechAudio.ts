/**
 * Client cache of Gemini speech clips (/api/tts), as object URLs. Shared by every speaker so a
 * line prefetched during playback plays instantly. After a failure Gemini is skipped for a
 * minute and callers use the browser voice instead.
 */

export type SpeechLane = 'trace' | 'mentor';

/**
 * Which lanes use Gemini's voice. Alex's conversation always does. Step narration needs one clip
 * per step, which the free tier (10 clips per day) cannot cover, so it uses the best browser voice
 * unless NEXT_PUBLIC_GEMINI_NARRATION=on (set it once billing is enabled).
 */
export const GEMINI_NARRATION = process.env.NEXT_PUBLIC_GEMINI_NARRATION === 'on';

export function usesGeminiVoice(lane: SpeechLane): boolean {
  return lane === 'mentor' || GEMINI_NARRATION;
}

const CACHE_LIMIT = 60;
const BACKOFF_MS = 60_000;
const cache = new Map<string, Promise<string | null>>();
let downUntil = 0;

/** When every Gemini voice model is over its daily quota: the time the first one resets (ms). */
let quotaResetsAt = 0;
const quotaListeners = new Set<() => void>();

function setQuotaResetsAt(at: number) {
  if (at === quotaResetsAt) return;
  quotaResetsAt = at;
  for (const listener of quotaListeners) listener();
}

/** For useSyncExternalStore: subscribe to changes of the quota reset time. */
export function subscribeVoiceQuota(listener: () => void) {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

/**
 * Time (ms since epoch) when the Gemini voice comes back after hitting its quota; 0 when it never
 * hit it. Callers compare with the clock (a store snapshot must not change on its own).
 */
export function voiceQuotaResetsAt(): number {
  return quotaResetsAt;
}

export function fetchSpeechAudio(text: string, lane: SpeechLane): Promise<string | null> {
  const key = `${lane}\u0000${text}`;
  const cached = cache.get(key);
  if (cached) return cached;
  if (Date.now() < downUntil) return Promise.resolve(null);
  let retryMs = BACKOFF_MS;
  const pending = fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, lane }),
  })
    .then((response) => {
      // Over quota: Retry-After says how long to stay on the browser voice.
      const after = Number(response.headers.get('Retry-After'));
      if (response.status === 429 && after > 0) {
        retryMs = after * 1000;
        setQuotaResetsAt(Date.now() + retryMs);
      } else if (response.ok) {
        setQuotaResetsAt(0);
      }
      return response.ok ? response.blob() : null;
    })
    .then((blob) => (blob && blob.size > 0 ? URL.createObjectURL(blob) : null))
    .catch(() => null)
    .then((url) => {
      if (!url) {
        cache.delete(key);
        downUntil = Date.now() + retryMs;
      }
      return url;
    });
  cache.set(key, pending);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = cache.get(oldest);
    cache.delete(oldest);
    void evicted?.then((url) => url && URL.revokeObjectURL(url));
  }
  return pending;
}

/** Starts generating a clip that is likely to be spoken soon. */
export function prefetchSpeech(text: string, lane: SpeechLane = 'trace') {
  const clean = text.replace(/[`*_#]/g, '').trim();
  if (clean && typeof window !== 'undefined' && usesGeminiVoice(lane)) void fetchSpeechAudio(clean, lane);
}
