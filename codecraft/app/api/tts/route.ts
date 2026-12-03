import { createHash } from 'crypto';
import { NextResponse } from 'next/server';
import { TTS_VOICE, generateSpeech, geminiKey, speechRetryAfterMs } from '@/lib/ai/gemini';
import { speakable } from '@/src/utils/speakable';

export const dynamic = 'force-dynamic';

/**
 * POST { text, lane } -> audio/wav spoken by Gemini in the tutor's voice.
 * 503 when no key is configured or Gemini fails; the client then uses the browser's voice.
 */

const MAX_TEXT = 600;
const CACHE_LIMIT = 80;
const cache = new Map<string, Buffer>();

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; lane?: unknown } | null;
  const text = speakable(typeof body?.text === 'string' ? body.text : '').slice(0, MAX_TEXT);
  const lane = body?.lane === 'mentor' ? 'mentor' : 'trace';
  if (!text) return NextResponse.json({ error: 'no text' }, { status: 400 });
  if (!geminiKey()) return NextResponse.json({ error: 'no key' }, { status: 503 });

  // Keyed by voice and text only: whichever model in the chain made the clip, it can be replayed.
  const key = createHash('sha256').update(`${TTS_VOICE()}|${lane}|${text}`).digest('hex');
  let audio = cache.get(key);
  if (audio) cache.delete(key);
  else {
    audio = (await generateSpeech(text)) ?? undefined;
    const wait = speechRetryAfterMs();
    if (!audio && wait > 0) {
      // Over the Gemini speech quota: tell the client how long to use the browser voice.
      return NextResponse.json(
        { error: 'speech quota exhausted' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(wait / 1000)) } },
      );
    }
    if (!audio) return NextResponse.json({ error: 'speech unavailable' }, { status: 503 });
  }
  cache.set(key, audio);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return new NextResponse(new Uint8Array(audio), {
    headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'private, max-age=3600' },
  });
}
