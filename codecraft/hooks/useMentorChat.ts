import { useCallback, useEffect, useRef, useState } from 'react';
import { MENTOR_SEED, MENTOR_TOPICS } from '@/lib/mock-data';
import type { TraceFrame } from '@/lib/trace';
import type { ChatMessage, SelectionRange, Step } from '@/lib/types';
import { describeChanges, summarizeMemory } from '@/src/utils/stepFacts';

/** What the mentor knows about the screen right now. */
export type MentorContext = {
  step: Step;
  index: number;
  total: number;
  /** Optional live context for the Gemini tutor. */
  code?: string;
  frame?: TraceFrame;
  previousFrame?: TraceFrame;
  structures?: string[];
  selectionRange?: SelectionRange | null;
  passInfo?: { passIndex: number; totalPasses: number; stepInPass: number; passStepCount: number };
};

function offlineReply(question: string, context: MentorContext): string {
  const topic = MENTOR_TOPICS.find((item) => item.match.test(question));
  if (topic) return topic.reply;
  const { step, index, total } = context;
  const detail = step.detail ? ` ${step.detail}` : '';
  return `Step ${index} of ${total}, line ${step.line}: ${step.title}.${detail}`;
}

async function askGemini(question: string, context: MentorContext, history: ChatMessage[]): Promise<string | null> {
  const { step, index, total, code = '', frame, previousFrame, structures = [], selectionRange, passInfo } = context;
  const response = await fetch('/api/mentor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question,
      code,
      ...(selectionRange ? { selectionRange, selectedText: selectionRange.selectedText, passInfo } : {}),
      history: history.slice(-10).map((message) => ({ role: message.role, text: message.text })),
      context: {
        position: `step ${index} of ${total}`,
        line: String(step.line),
        source: (code.split('\n')[step.line - 1] ?? '').trim(),
        title: step.title,
        detail: step.detail,
        facts: describeChanges(frame, previousFrame),
        structures,
        memory: summarizeMemory(frame),
        stdout: step.out.join('\n').slice(-400),
        error: step.err ?? '',
        ubWarning: frame?.ub_warning ?? '',
      },
    }),
  }).catch(() => null);
  if (!response?.ok) return null;
  const payload = (await response.json().catch(() => null)) as { reply?: string } | null;
  return payload?.reply?.trim() || null;
}

/**
 * The AI mentor. Asks Gemini (/api/mentor) with the conversation so far and the memory on
 * screen; if Gemini is unavailable it answers offline (known topics, else the current step).
 * `onReply` lets the workbench speak answers when voice is on.
 */
export function useMentorChat(context: MentorContext, onReply?: (text: string) => void) {
  const [messages, setMessages] = useState<ChatMessage[]>(MENTOR_SEED);
  const [thinking, setThinking] = useState(false);
  /** Whether the last answer came from Gemini (false: offline notes). */
  const [live, setLive] = useState<boolean | null>(null);
  const counter = useRef(10);
  const latest = useRef({ context, onReply, messages });
  latest.current = { context, onReply, messages };
  const request = useRef(0);

  useEffect(() => () => { request.current += 1; }, []);

  const send = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) return;
    const id = ++request.current;
    // Answer about the step that was on screen when the question was asked.
    const { context: asked, messages: history } = latest.current;
    setMessages((m) => [...m, { id: counter.current++, role: 'user', text: clean }]);
    setThinking(true);
    void askGemini(clean, asked, history).then((answer) => {
      if (id !== request.current) return;
      const reply = answer ?? offlineReply(clean, asked);
      setLive(Boolean(answer));
      setMessages((m) => [...m, { id: counter.current++, role: 'ai', text: reply }]);
      setThinking(false);
      latest.current.onReply?.(reply);
    });
  }, []);

  return { messages, thinking, live, send };
}
export type MentorChat = ReturnType<typeof useMentorChat>;
