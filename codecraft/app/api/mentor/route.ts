import { NextResponse } from 'next/server';
import { generateText, type ChatTurn } from '@/lib/ai/gemini';
import { speakable } from '@/src/utils/speakable';

export const dynamic = 'force-dynamic';

/**
 * Alex, the conversational tutor. POST { question, code, context, history? } -> { reply, live }.
 * Gemini gets the conversation so far plus what is really in memory at the current step.
 * 503 when Gemini is unavailable: the client answers offline instead (lib/mock-data topics).
 */

const PROMPT = `You are Alex, a friendly, patient senior computer-science student tutoring a classmate who is watching an animation of their C program's memory.
- Talk like a person in a conversation: short, warm, natural. Usually 2 sentences, never more than 3, and about 50 words at most (every reply is spoken aloud).
- Ground every answer in the CURRENT memory state and step you are given: name the real variables, values and nodes. Never invent values.
- Use an everyday analogy only when it truly helps.
- When the student is learning a concept, end with one short question that makes them think, but answer direct questions directly first.
- Your reply is spoken aloud: no markdown, no code blocks, no bullet points, no raw memory addresses, and write operators as words (say "head's next", not "head->next").
- If they ask something unrelated to programming, gently steer back to the code.`;

// A spoken reply over ~400 characters takes 25+ s to hear; the prompt asks for ~50 words.
const MAX_REPLY = 420;

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const list = (value: unknown, max: number) => (Array.isArray(value) ? value.slice(0, max).map((item) => clip(item, 200)).filter(Boolean) : []);

function readHistory(value: unknown): ChatTurn[] {
  if (!Array.isArray(value)) return [];
  const turns = value.slice(-10).flatMap((raw: unknown): ChatTurn[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const turn = raw as Record<string, unknown>;
    const text = clip(turn.text, 800);
    return text ? [{ role: turn.role === 'ai' ? 'model' : 'user', text }] : [];
  });
  // Gemini expects the conversation to start with the user.
  while (turns[0]?.role === 'model') turns.shift();
  return turns;
}

function shorten(text: string) {
  const clean = speakable(text);
  if (clean.length <= MAX_REPLY) return clean;
  const slice = clean.slice(0, MAX_REPLY);
  const stop = Math.max(slice.lastIndexOf('.'), slice.lastIndexOf('?'), slice.lastIndexOf('!'));
  return (stop > 80 ? slice.slice(0, stop + 1) : slice).trim();
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const question = clip(body?.question, 500);
  if (!question) return NextResponse.json({ error: 'no question' }, { status: 400 });
  const context = (body?.context && typeof body.context === 'object' ? body.context : {}) as Record<string, unknown>;
  const rawSel = body?.selectionRange && typeof body.selectionRange === 'object' ? (body.selectionRange as Record<string, unknown>) : null;
  const rawPass = body?.passInfo && typeof body.passInfo === 'object' ? (body.passInfo as Record<string, unknown>) : null;
  const selectedText = clip(body?.selectedText ?? rawSel?.selectedText, 2_000);
  const focusSummary =
    rawSel && typeof rawSel.startLine === 'number' && typeof rawSel.endLine === 'number'
      ? `Focused selection: lines ${Math.floor(rawSel.startLine)}-${Math.floor(rawSel.endLine)}${
          rawPass && typeof rawPass.passIndex === 'number' && typeof rawPass.totalPasses === 'number'
            ? ` (pass ${Math.floor(rawPass.passIndex)} of ${Math.floor(rawPass.totalPasses)}, step ${Math.floor(Number(rawPass.stepInPass ?? 1))} of ${Math.floor(Number(rawPass.passStepCount ?? 1))})`
            : ''
        }`
      : '';

  const situation = [
    'Current C program:',
    clip(body?.code, 6_000) || '(no source loaded)',
    '',
    focusSummary,
    selectedText ? `Highlighted block:\n${selectedText}` : '',
    `Animation position: ${clip(context.position, 40)}, line ${clip(context.line, 10)}: ${clip(context.source, 240)}`,
    `This step: ${clip(context.title, 160)}. ${clip(context.detail, 600)}`,
    list(context.facts, 8).length ? `What this step changed: ${list(context.facts, 8).join('; ')}` : '',
    list(context.structures, 6).length ? `Data structures on screen: ${list(context.structures, 6).join(', ')}` : '',
    clip(context.memory, 2_500) ? `Memory right now:\n${clip(context.memory, 2_500)}` : '',
    clip(context.stdout, 400) ? `Program output so far: ${clip(context.stdout, 400)}` : '',
    clip(context.error, 400) ? `The program stopped with an error: ${clip(context.error, 400)}` : '',
    clip(context.ubWarning, 200)
      ? `Undefined behaviour on this line (the program keeps running, but the result is not reliable): ${clip(context.ubWarning, 200)}. If asked, explain why reading uninitialized or freed memory is dangerous in C, using this program's variable.`
      : '',
    '',
    `Student: ${question}`,
  ].filter(Boolean).join('\n');

  const reply = await generateText({
    system: PROMPT,
    turns: [...readHistory(body?.history), { role: 'user', text: situation }],
    maxTokens: 400,
    temperature: 0.7,
    timeoutMs: 15_000,
  });
  if (!reply) return NextResponse.json({ error: 'mentor unavailable' }, { status: 503 });
  return NextResponse.json({ reply: shorten(reply), live: true });
}
