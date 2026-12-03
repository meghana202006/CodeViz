/**
 * Minimal Gemini REST client for the tutor (server only: imported by app/api routes).
 * The key comes only from the environment; every caller has a local fallback when this
 * returns null.
 */

const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export function geminiKey(): string | null {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null;
}

// Measured 2026-11-29: gemini-3.5-flash-lite (minimal thinking) answers in ~2 s; gemini-3.8-flash
// took over 60 s. Override with env vars.
export const TEXT_MODEL = () => process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

/**
 * Speech models tried in order. On the free tier each has its own limit of 10 clips per day, so
 * falling through the chain gives about 40 Gemini-voiced replies a day instead of 10. Probed
 * 2026-11-29 with this key: all four return audio (3–5 s per sentence) with both voices;
 * gemini-2.5-pro-preview-tts is left out (no free quota). Override with a comma list in
 * GEMINI_TTS_MODELS.
 */
const DEFAULT_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
];
export const TTS_MODELS = (): string[] => {
  const list = (process.env.GEMINI_TTS_MODELS ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_TTS_MODELS;
};
// "Achird" is listed as a friendly voice, warmer than the firm "Kore"; if a model rejects the
// name, generateSpeech() retries with Kore. Try others (e.g. Sulafat: warm, Puck: upbeat) via env.
export const TTS_VOICE = () => process.env.GEMINI_TTS_VOICE || 'Achird';
const FALLBACK_VOICE = 'Kore';
const THINKING = () => process.env.GEMINI_THINKING || 'minimal';

export type ChatTurn = { role: 'user' | 'model'; text: string };

type GenerateResponse = {
  candidates?: { content?: { parts?: { text?: string; inlineData?: { mimeType?: string; data?: string } }[] } }[];
};

/** The model rejected the thinking setting; the caller retries without it. */
class ThinkingUnsupported extends Error {}

/** The TTS model does not know the requested voice name. */
class VoiceUnsupported extends Error {}

/** Quota exhausted (HTTP 429); Gemini says when to retry. */
class RateLimited extends Error {
  constructor(readonly retryMs: number) {
    super('rate limited');
  }
}

/** Reads Google's "retryDelay": "9962s" from a 429 body; defaults to one minute. */
function retryDelayMs(detail: string): number {
  const seconds = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(detail)?.[1];
  return seconds ? Math.ceil(Number(seconds) * 1000) : 60_000;
}

/** Per speech model: until when it is over quota (free tier: 10 clips per model per day). */
const speechBlockedUntil = new Map<string, number>();

/**
 * Milliseconds until some Gemini speech model may be tried again: 0 while any model in the chain
 * still has quota, otherwise the time until the first one resets.
 */
export function speechRetryAfterMs(): number {
  const now = Date.now();
  const waits = TTS_MODELS().map((model) => Math.max(0, (speechBlockedUntil.get(model) ?? 0) - now));
  return Math.min(...waits);
}

async function call(model: string, body: unknown, timeoutMs: number): Promise<GenerateResponse | null> {
  const key = geminiKey();
  if (!key || !/^[\w.-]+$/.test(model)) return null;
  const response = await fetch(`${BASE}/${model}:generateContent`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    console.warn(`[gemini] ${model} answered ${response.status}`);
    if (response.status === 400 && /thinking/i.test(detail)) throw new ThinkingUnsupported();
    if (response.status === 400 && /voice/i.test(detail)) throw new VoiceUnsupported();
    if (response.status === 429) throw new RateLimited(retryDelayMs(detail));
    return null;
  }
  return (await response.json()) as GenerateResponse;
}

/** Text generation. With `json` set, the reply is constrained to that response schema. */
export async function generateText(options: {
  system: string;
  turns: ChatTurn[];
  maxTokens: number;
  temperature?: number;
  json?: unknown;
  timeoutMs?: number;
}): Promise<string | null> {
  const body = (thinking: boolean) => ({
    systemInstruction: { parts: [{ text: options.system }] },
    contents: options.turns.map((turn) => ({ role: turn.role, parts: [{ text: turn.text }] })),
    generationConfig: {
      temperature: options.temperature ?? 0.7,
      maxOutputTokens: options.maxTokens,
      ...(thinking ? { thinkingConfig: { thinkingLevel: THINKING() } } : {}),
      ...(options.json ? { responseMimeType: 'application/json', responseSchema: options.json } : {}),
    },
  });
  const timeout = options.timeoutMs ?? 15_000;
  const payload = await call(TEXT_MODEL(), body(true), timeout).catch((error: unknown) =>
    error instanceof ThinkingUnsupported ? call(TEXT_MODEL(), body(false), timeout).catch(() => null) : null,
  );
  const text = payload?.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
  return text.trim() || null;
}

/** Wraps raw 16-bit PCM (audio/L16) in a WAV header so browsers can play it. */
function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * Speech for `text` in the tutor's voice, as WAV. Null when Gemini is unavailable.
 * Plain text only: a style instruction in front of it is read aloud too (measured 14.6 s of
 * audio instead of 4.8 s), so warmth comes from the narration wording instead.
 */
export async function generateSpeech(text: string): Promise<Buffer | null> {
  const request = (model: string, voiceName: string) =>
    call(
      model,
      {
        contents: [{ parts: [{ text }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
        },
      },
      25_000,
    );

  // Same voice on every model, so a switch mid-conversation is hard to notice.
  for (const model of TTS_MODELS()) {
    if ((speechBlockedUntil.get(model) ?? 0) > Date.now()) continue;
    let limited = false;
    const onError = (error: unknown) => {
      if (error instanceof RateLimited) {
        speechBlockedUntil.set(model, Date.now() + error.retryMs);
        limited = true;
      }
      return null;
    };
    const payload = await request(model, TTS_VOICE()).catch((error: unknown) =>
      error instanceof VoiceUnsupported ? request(model, FALLBACK_VOICE).catch(onError) : onError(error),
    );
    const inline = payload?.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData;
    if (inline?.data) {
      const bytes = Buffer.from(inline.data, 'base64');
      const mime = inline.mimeType ?? '';
      return mime.toLowerCase().includes('wav') ? bytes : pcmToWav(bytes, Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24_000));
    }
    // Over quota: try the next model. Any other failure (network, timeout): stop and use the
    // browser voice rather than making the student wait through every model.
    if (!limited) return null;
  }
  return null;
}
