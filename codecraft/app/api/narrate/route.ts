import { NextResponse } from 'next/server';
import { generateText, geminiKey } from '@/lib/ai/gemini';

export const dynamic = 'force-dynamic';

/**
 * POST { code, structures?, steps: [{ index, line, source, event, title, facts[] }] } (≤ 20 steps)
 *   -> { lines: { [index]: string } }
 * One short, human narration line per step, written by Gemini from what actually changed.
 * 503 when Gemini is unavailable; the player then reads the step's own explanation.
 */

const MAX_STEPS = 20;
const MAX_CODE = 6_000;

type StepIn = {
  index: number;
  line: number;
  source: string;
  event: string;
  title: string;
  facts: string[];
  passIndex?: number;
  totalPasses?: number;
};

const SYSTEM = `You are Alex, a warm computer-science tutor narrating a C program as it runs, one step at a time, for a student watching an animation of memory.
For each step write ONE or TWO short spoken sentences (at most 28 words total).
- Sound human and encouraging, like you are sitting next to the student. Vary how sentences start.
- Say what happened and why it matters for the data structure, using the real names and values from the facts.
- Never read raw memory addresses aloud; say "the new node", "the node holding 20", and so on.
- No markdown, no code, no symbols like -> or ==; write words a voice can read.
- Keep continuity with neighbouring steps, but do not repeat the previous step.`;

const SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: { index: { type: 'INTEGER' }, text: { type: 'STRING' } },
    required: ['index', 'text'],
  },
};

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : '');

function readSteps(value: unknown): StepIn[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_STEPS).flatMap((raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const step = raw as Record<string, unknown>;
    if (typeof step.index !== 'number' || typeof step.line !== 'number') return [];
    return [{
      index: Math.floor(step.index),
      line: Math.floor(step.line),
      source: clip(step.source, 200),
      event: clip(step.event, 40),
      title: clip(step.title, 120),
      facts: Array.isArray(step.facts) ? step.facts.slice(0, 8).map((fact) => clip(fact, 160)) : [],
      ...(typeof step.passIndex === 'number' ? { passIndex: Math.floor(step.passIndex) } : {}),
      ...(typeof step.totalPasses === 'number' ? { totalPasses: Math.floor(step.totalPasses) } : {}),
    }];
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const steps = readSteps(body?.steps);
  if (steps.length === 0) return NextResponse.json({ error: 'no steps' }, { status: 400 });
  if (!geminiKey()) return NextResponse.json({ error: 'no key' }, { status: 503 });

  const structures = Array.isArray(body?.structures) ? body.structures.slice(0, 6).map((name) => clip(name, 60)).join(', ') : '';
  const rawSel = body?.selectionRange && typeof body.selectionRange === 'object' ? (body.selectionRange as Record<string, unknown>) : null;
  const selRange =
    rawSel && typeof rawSel.startLine === 'number' && typeof rawSel.endLine === 'number'
      ? `Lines ${Math.floor(rawSel.startLine)}–${Math.floor(rawSel.endLine)}`
      : '';
  const selectedText = clip(body?.selectedText ?? rawSel?.selectedText, 2_000);
  const prompt = [
    'Program:',
    clip(body?.code, MAX_CODE),
    structures ? `Data structures on screen: ${structures}` : '',
    selRange || selectedText
      ? `Focused selection (${selRange || 'highlighted block'}):\n${selectedText}\nFocus narration specifically on what this highlighted block is doing in each pass/step.`
      : '',
    'Steps to narrate (JSON):',
    JSON.stringify(steps),
    'Return a JSON array with one {index, text} per step, same indexes.',
  ].filter(Boolean).join('\n');

  const raw = await generateText({ system: SYSTEM, turns: [{ role: 'user', text: prompt }], maxTokens: 2_000, temperature: 0.8, json: SCHEMA, timeoutMs: 20_000 });
  if (!raw) return NextResponse.json({ error: 'narration unavailable' }, { status: 503 });
  try {
    const parsed: unknown = JSON.parse(raw);
    const wanted = new Set(steps.map((step) => step.index));
    const lines: Record<number, string> = {};
    if (Array.isArray(parsed)) {
      for (const item of parsed as { index?: unknown; text?: unknown }[]) {
        if (typeof item.index === 'number' && typeof item.text === 'string' && wanted.has(item.index) && item.text.trim()) {
          lines[item.index] = item.text.trim().slice(0, 300);
        }
      }
    }
    return NextResponse.json({ lines });
  } catch {
    return NextResponse.json({ error: 'unreadable narration' }, { status: 503 });
  }
}
