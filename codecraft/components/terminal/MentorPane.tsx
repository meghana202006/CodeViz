'use client';
import { Mic, Send, Sparkles, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MentorChat } from '@/hooks/useMentorChat';
import { useListening } from '@/hooks/useListening';
import { useVoiceQuota } from '@/hooks/useVoiceQuota';
import { MENTOR_SUGGESTIONS } from '@/lib/mock-data';
import type { SelectionRange } from '@/lib/types';
import { cn } from '@/lib/utils';

type Props = {
  chat: MentorChat;
  voice: boolean;
  /** Alex is speaking (or loading speech) right now. */
  speaking: boolean;
  /** Called when the student starts talking: stop Alex's voice and pause playback (barge-in). */
  onListenStart: () => void;
  selectionRange?: SelectionRange | null;
  passLabel?: string | null;
};

/** Delay before hands-free mode reopens the mic after Alex finishes, so his voice is not picked up. */
const REOPEN_MS = 400;

export function MentorPane({ chat, voice, speaking, onListenStart, selectionRange, passLabel }: Props) {
  const [draft, setDraft] = useState('');
  const [handsFree, setHandsFree] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const listen = useListening((text) => chat.send(text));
  const quota = useVoiceQuota();

  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [chat.messages.length, chat.thinking, listen.interim]);

  const submit = () => { chat.send(draft); setDraft(''); };
  const startListening = () => {
    onListenStart();
    listen.start();
  };
  const onMic = () => {
    if (listen.listening) listen.stop();
    else startListening();
  };

  // Hands-free conversation: after Alex answers and finishes speaking, listen again.
  const lastReply = [...chat.messages].reverse().find((message) => message.role === 'ai')?.id ?? -1;
  const answered = useRef(lastReply);
  const latestStart = useRef(startListening);
  latestStart.current = startListening;
  useEffect(() => {
    if (!handsFree || chat.thinking || speaking || listen.listening || lastReply === answered.current) return;
    const id = window.setTimeout(() => {
      answered.current = lastReply;
      latestStart.current();
    }, REOPEN_MS);
    return () => window.clearTimeout(id);
  }, [handsFree, chat.thinking, speaking, listen.listening, lastReply]);

  const toggleHandsFree = () => {
    const next = !handsFree;
    setHandsFree(next);
    answered.current = lastReply;
    if (next && !listen.listening) startListening();
    if (!next && listen.listening) listen.stop();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        <div className="flex items-center gap-2 text-[11px] text-ink-dim">
          <span className={cn('rounded border px-1.5 py-px font-mono', chat.live === false ? 'border-line' : 'border-gold/40 text-gold')}>
            {chat.live === false ? 'offline' : 'Gemini'}
          </span>
          {chat.live === false
            ? 'Gemini is unavailable, so answers come from the current step.'
            : 'Talk or type to Alex. He sees the memory on screen and remembers the conversation.'}
        </div>
        {selectionRange && (
          <div className="rounded-md border border-gold/30 bg-gold/10 px-2.5 py-1.5 font-mono text-[11.5px] text-gold">
            Focused on {selectionRange.startLine === selectionRange.endLine ? `Line ${selectionRange.startLine}` : `Lines ${selectionRange.startLine}–${selectionRange.endLine}`}
            {passLabel ? ` • ${passLabel}` : ''}
          </div>
        )}
        {voice && (
          <div className="rounded-md border border-gold/25 bg-gold/5 px-2.5 py-1.5 text-[12px] text-gold">
            Voice is on. Alex speaks his answers, and steps are narrated as they play. Talking to Alex pauses the animation.
          </div>
        )}
        {voice && quota.limited && (
          <div className="rounded-md border border-line bg-surface-raised px-2.5 py-1.5 text-[12px] leading-5 text-ink-muted" role="status">
            Alex is using your device&apos;s voice until <span className="text-ink">{quota.until}</span>, when Gemini&apos;s free
            daily voice limit resets. His answers are unchanged.
            {quota.isEdge
              ? ' Edge’s natural voice is being used.'
              : ' For the most natural fallback voice, open CodeCraft in Microsoft Edge.'}
          </div>
        )}
        {chat.messages.map((m) => (
          <div key={m.id} className={cn('flex animate-msg-in gap-2', m.role === 'user' && 'justify-end')}>
            {m.role === 'ai' && <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-gold/15 text-gold"><Sparkles className="h-3.5 w-3.5" /></span>}
            <p className={cn('max-w-[85%] rounded-lg border px-3 py-2 text-[13px] leading-5', m.role === 'user' ? 'border-gold/25 bg-gold/10 text-ink' : 'border-line bg-surface-raised text-ink')}>{m.text}</p>
          </div>
        ))}
        {listen.listening && (
          <div className="flex justify-end" aria-live="polite">
            <p className="max-w-[85%] rounded-lg border border-dashed border-gold/40 px-3 py-2 text-[13px] leading-5 text-ink-muted">
              {listen.interim || 'Listening…'}
            </p>
          </div>
        )}
        {chat.thinking && (
          <div className="flex gap-2">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-gold/15 text-gold"><Sparkles className="h-3.5 w-3.5" /></span>
            <span className="flex items-center gap-1 rounded-lg border border-line bg-surface-raised px-3 py-3" aria-label="Mentor is typing">
              {[0, 0.2, 0.4].map((d) => <span key={d} className="h-1.5 w-1.5 animate-dot rounded-full bg-ink-muted" style={{ animationDelay: `${d}s` }} />)}
            </span>
          </div>
        )}
        <div ref={end} />
      </div>
      <div className="shrink-0 border-t border-line p-2">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {MENTOR_SUGGESTIONS.map((q) => (
            <button key={q} type="button" onClick={() => chat.send(q)} className="rounded-full border border-line px-2.5 py-1 text-[11.5px] text-ink-muted transition-colors hover:border-gold/40 hover:text-ink">{q}</button>
          ))}
          {listen.supported && (
            <button
              type="button"
              onClick={toggleHandsFree}
              aria-pressed={handsFree}
              title="After Alex answers, the mic opens again so you can keep talking"
              className={cn(
                'ml-auto rounded-full border px-2.5 py-1 text-[11.5px] transition-colors',
                handsFree ? 'border-gold/50 bg-gold/15 text-gold' : 'border-line text-ink-muted hover:border-gold/40 hover:text-ink',
              )}
            >
              Hands-free {handsFree ? 'on' : 'off'}
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-line bg-obsidian px-2 py-1.5 transition-colors focus-within:border-gold/50">
          {listen.supported && (
            <button
              type="button"
              onClick={onMic}
              disabled={chat.thinking}
              aria-pressed={listen.listening}
              aria-label={listen.listening ? 'Stop listening' : 'Talk to Alex'}
              title={listen.listening ? 'Stop listening' : 'Talk to Alex (stops his voice and pauses playback)'}
              className={cn(
                'grid h-7 w-7 shrink-0 place-items-center rounded-full transition-colors disabled:opacity-40',
                listen.listening ? 'bg-danger text-ink motion-safe:animate-pulse' : 'bg-gold/15 text-gold hover:bg-gold/25',
              )}
            >
              {listen.listening ? <Square className="h-3 w-3 fill-current" /> : <Mic className="h-3.5 w-3.5" />}
            </button>
          )}
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit(); }}
            placeholder={listen.supported ? 'Ask about this step, or tap the mic' : 'Ask about this step'}
            aria-label="Message the AI mentor"
            className="min-w-0 flex-1 bg-transparent text-[13px] placeholder:text-ink-dim focus:outline-none"
          />
          <button type="button" onClick={submit} disabled={!draft.trim()} aria-label="Send message" className="grid h-6 w-6 place-items-center rounded-md text-gold transition-colors hover:bg-gold/10 disabled:text-ink-dim disabled:hover:bg-transparent">
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
        {listen.error && <p className="mt-1.5 px-1 text-[11.5px] text-danger" role="alert">{listen.error}</p>}
      </div>
    </div>
  );
}
