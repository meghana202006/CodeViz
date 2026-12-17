/**
 * Minimal Gemini REST client for the tutor (server only: imported by app/api routes).
 * The key comes only from the environment; every caller has a local fallback when this
 * returns null.
 */

import { sampleString, stringBuffer } from '@/lib/seedDriver';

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

export type SynthesizedHarness = {
  mode: 'helper_driver' | 'wrap_in_main';
  preamble: string;
  driver: string;
};

const HARNESS_SYSTEM = `You are a C11 build-harness generator for an interactive memory visualizer.
Given extracted C definitions (includes/typedefs/structs) and a user-selected C snippet that lacks main() or cannot compile standalone:
1. If the snippet defines one or more complete functions (e.g. a helper like Node* reverse(Node* head)), choose mode "helper_driver", leave preamble empty, and write a minimal compilable int main(void) in driver that creates realistic sample data (such as 3 heap nodes or a small array) and calls the snippet's function.
2. If the snippet is raw statements/loops without a function signature, choose mode "wrap_in_main", put minimal variable/data initialization needed for the snippet to compile in preamble, and put cleanup / "return 0;" in driver.
Rules:
- Do NOT repeat the definitions or the snippet itself inside preamble or driver.
- Keep sample data small (3 to 5 elements) so the execution trace is crisp.
- Strings must suit what the function does with them (an infix expression like "a+b*(c-d)" for infix-to-postfix, a postfix one like "23+4*" for evaluation, brackets for a balance check), never a placeholder word.
- A string the function writes into (an output such as postfix, result or dest) is a char array with room to spare, e.g. char out[64] = "";.
- Must compile cleanly under GCC -std=c11 with standard headers (<stdio.h>, <stdlib.h>, <string.h>, <stdbool.h>).`;

const HARNESS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    mode: { type: 'STRING', enum: ['helper_driver', 'wrap_in_main'] },
    preamble: { type: 'STRING' },
    driver: { type: 'STRING' },
  },
  required: ['mode', 'preamble', 'driver'],
};

function findStructBody(typeName: string, sources: string): string | null {
  const bare = typeName.replace(/^struct\s+/, '').trim();
  if (!bare) return null;
  const escaped = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match `typedef struct X? { ... } bare;` or `struct bare { ... };`
  const typedefRe = new RegExp(`typedef\\s+struct\\b[^{;]*\\{([\\s\\S]*?)\\}\\s*${escaped}\\s*;`);
  const structRe = new RegExp(`struct\\s+${escaped}\\s*\\{([\\s\\S]*?)\\}\\s*;`);
  return typedefRe.exec(sources)?.[1] ?? structRe.exec(sources)?.[1] ?? null;
}

function firstScalarField(structBody: string): string | null {
  for (const line of structBody.split(';')) {
    const clean = line.trim();
    if (!clean || clean.includes('*') || clean.includes('[')) continue;
    const match = /\b(?:int|long|short|float|double|char|size_t)\s+([A-Za-z_]\w*)$/.exec(clean);
    if (match) return match[1];
  }
  return null;
}

function buildArgSetup(paramsRaw: string, sources: string): { setupLines: string[]; args: string[] } | null {
  const params = paramsRaw.split(',').map((p) => p.trim()).filter(Boolean);
  const setupLines: string[] = [];
  const args: string[] = [];
  let lastArrayLen: number | null = null;
  let afterString = false;
  const inputStrings: string[] = [];
  const strings: { line: number; varName: string; value: string; output: boolean }[] = [];

  for (let i = 0; i < params.length; i += 1) {
    const param = params[i];
    // Array parameter like `int arr[]` or `int a[10]`
    const arrMatch = /^(?:const\s+)?([A-Za-z_][\w\s]*?)\s+([A-Za-z_]\w*)\s*\[[^\]]*\]$/.exec(param);
    if (arrMatch) {
      const baseType = arrMatch[1].trim();
      const varName = `arg_${i}`;
      setupLines.push(`  ${baseType} ${varName}[] = {10, 20, 30, 40};`);
      args.push(varName);
      lastArrayLen = 4;
      continue;
    }

    // Pointer parameter like `Node* head`, `struct Node *root`, `int *arr`
    const ptrMatch = /^(?:const\s+)?([A-Za-z_][\w\s]*?)\s*\*+\s*([A-Za-z_]\w*)$/.exec(param);
    if (ptrMatch) {
      const baseType = ptrMatch[1].trim();
      const varName = `arg_${i}`;
      if (/\bchar$/.test(baseType)) {
        const sample = sampleString(ptrMatch[2], param, afterString);
        if (!sample.output) inputStrings.push(sample.value);
        // Declared once every input string is known, so an output buffer can fit them.
        strings.push({ line: setupLines.length, varName, ...sample });
        setupLines.push('');
        args.push(varName);
        afterString = true;
        continue;
      }
      if (/^(?:int|long|short|float|double|size_t)$/.test(baseType)) {
        setupLines.push(`  ${baseType} ${varName}[] = {10, 20, 30, 40};`);
        args.push(varName);
        lastArrayLen = 4;
        continue;
      }
      const body = findStructBody(baseType, sources);
      if (body) {
        const scalar = firstScalarField(body);
        const hasNext = /\*\s*next\b/.test(body);
        const hasPrev = /\*\s*prev\b/.test(body);
        const hasLeft = /\*\s*left\b/.test(body);
        const hasRight = /\*\s*right\b/.test(body);
        const n0 = `${varName}_0`;
        const n1 = `${varName}_1`;
        const n2 = `${varName}_2`;
        setupLines.push(`  ${baseType}* ${n0} = (${baseType}*)calloc(1, sizeof(${baseType}));`);
        if (hasNext || (hasLeft && hasRight)) {
          setupLines.push(`  ${baseType}* ${n1} = (${baseType}*)calloc(1, sizeof(${baseType}));`);
          setupLines.push(`  ${baseType}* ${n2} = (${baseType}*)calloc(1, sizeof(${baseType}));`);
          if (scalar) {
            if (hasNext) {
              setupLines.push(`  ${n0}->${scalar} = 10; ${n1}->${scalar} = 20; ${n2}->${scalar} = 30;`);
            } else {
              setupLines.push(`  ${n0}->${scalar} = 20; ${n1}->${scalar} = 10; ${n2}->${scalar} = 30;`);
            }
          }
          if (hasNext) {
            setupLines.push(`  ${n0}->next = ${n1}; ${n1}->next = ${n2}; ${n2}->next = NULL;`);
            if (hasPrev) setupLines.push(`  ${n1}->prev = ${n0}; ${n2}->prev = ${n1};`);
          } else if (hasLeft && hasRight) {
            setupLines.push(`  ${n0}->left = ${n1}; ${n0}->right = ${n2};`);
          }
        } else if (scalar) {
          setupLines.push(`  ${n0}->${scalar} = 10;`);
        }
        args.push(n0);
        continue;
      }
      setupLines.push(`  ${baseType}* ${varName} = (${baseType}*)calloc(1, sizeof(${baseType}));`);
      args.push(varName);
      continue;
    }

    // Scalar parameter like `int n`, `int key`, `double x`
    const scalarMatch = /^(?:const\s+)?([A-Za-z_][\w\s]*?)\s+([A-Za-z_]\w*)$/.exec(param);
    if (scalarMatch) {
      const baseType = scalarMatch[1].trim();
      const paramName = scalarMatch[2];
      if (/char$/.test(baseType)) {
        args.push("'a'");
      } else if (lastArrayLen !== null && /^(n|len|size|count)$/i.test(paramName)) {
        args.push(String(lastArrayLen));
      } else {
        args.push('3');
      }
      continue;
    }

    return null;
  }
  for (const { line, varName, value, output } of strings) {
    setupLines[line] = `  ${stringBuffer(varName, value, output, inputStrings, (text) => JSON.stringify(text))}`;
  }
  return { setupLines, args };
}

function heuristicHarness(snippet: string, definitions: string): SynthesizedHarness | null {
  const trimmed = snippet.trim();
  if (!trimmed) return null;
  // Detect a function definition like `Node* sum_list(Node* head) { ... }`
  const fnMatch = /^\s*([A-Za-z_][\w\s*]*?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/.exec(trimmed);
  if (fnMatch) {
    const fnName = fnMatch[2];
    const paramsRaw = fnMatch[3].trim();
    if (!paramsRaw || paramsRaw === 'void') {
      return { mode: 'helper_driver', preamble: '', driver: `int main(void) {\n  ${fnName}();\n  return 0;\n}` };
    }
    const built = buildArgSetup(paramsRaw, `${definitions}\n${snippet}`);
    if (built) {
      return {
        mode: 'helper_driver',
        preamble: '',
        driver: ['int main(void) {', ...built.setupLines, `  ${fnName}(${built.args.join(', ')});`, '  return 0;', '}'].join('\n'),
      };
    }
    return null;
  }
  // Bare statements (no top-level function signature) wrapped inside main().
  return { mode: 'wrap_in_main', preamble: '', driver: 'return 0;' };
}

/**
 * Generates a minimal compilable C11 main() driver for a standalone or uncompilable C snippet.
 * Falls back to a lightweight heuristic when Gemini is unavailable.
 */
export async function synthesizeSelectionHarness(options: {
  definitions: string;
  snippet: string;
  fullCode: string;
}): Promise<SynthesizedHarness | null> {
  if (!geminiKey()) return heuristicHarness(options.snippet, options.definitions);

  const prompt = [
    'Extracted includes and type definitions:',
    options.definitions.slice(0, 4_000) || '(none)',
    '',
    'Selected C snippet:',
    options.snippet.slice(0, 4_000),
    '',
    'Surrounding file context (reference only):',
    options.fullCode.slice(0, 4_000),
  ].join('\n');

  const raw = await generateText({
    system: HARNESS_SYSTEM,
    turns: [{ role: 'user', text: prompt }],
    maxTokens: 1_200,
    temperature: 0.2,
    json: HARNESS_SCHEMA,
    timeoutMs: 12_000,
  });

  if (!raw) return heuristicHarness(options.snippet, options.definitions);
  try {
    const parsed = JSON.parse(raw) as Partial<SynthesizedHarness>;
    if (parsed.mode !== 'helper_driver' && parsed.mode !== 'wrap_in_main') {
      return heuristicHarness(options.snippet, options.definitions);
    }
    let driver = typeof parsed.driver === 'string' && parsed.driver.trim() ? parsed.driver : 'return 0;';
    if (parsed.mode === 'helper_driver' && !/\bmain\s*\(/.test(driver)) {
      driver = `int main(void) {\n${driver}\n  return 0;\n}`;
    }
    return {
      mode: parsed.mode,
      preamble: typeof parsed.preamble === 'string' ? parsed.preamble : '',
      driver,
    };
  } catch {
    return heuristicHarness(options.snippet, options.definitions);
  }
}
