'use client';
import { CornerDownLeft, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Step } from '@/lib/types';

type Props = {
  step: Step;
  finished: boolean;
  program: string;
  /** The program is paused at scanf/getchar/fgets on this step and needs a value. */
  waiting?: boolean;
  /** A re-run with the new input is in flight. */
  sending?: boolean;
  onSubmitInput?: (value: string) => void;
  onEndInput?: () => void;
};

/**
 * Terminal-style output. When the program waits for input, an inline field appears
 * right after its prompt, like a real terminal; Enter sends the line.
 */
export function ConsolePane({ step, finished, program, waiting, sending, onSubmitInput, onEndInput }: Props) {
  const [draft, setDraft] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (waiting && !sending) field.current?.focus();
  }, [waiting, sending]);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step.out.length, waiting]);

  const lines = step.out;
  // The prompt the program printed without a newline stays on the same line as the input field.
  const promptLine = waiting && lines.length ? lines[lines.length - 1] : '';
  const shown = waiting && lines.length ? lines.slice(0, -1) : lines;

  const submit = () => {
    if (!onSubmitInput || sending) return;
    onSubmitInput(draft);
    setDraft('');
  };

  return (
    <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-obsidian/60 p-3 font-mono text-[12.5px] leading-6">
      <div className="text-ink-dim"><span className="text-gold">$</span> ./{program}</div>
      {lines.length === 0 && !step.err && !waiting && <div className="italic text-ink-dim">No output yet. Step forward to see what printf writes.</div>}
      {shown.map((l, i) => <div key={i} className="whitespace-pre-wrap text-ink">{l}</div>)}
      {step.err && <div className="text-danger">{step.err}</div>}

      {waiting ? (
        <div className="mt-0.5">
          <form
            className="flex items-center gap-0"
            onSubmit={(event) => { event.preventDefault(); submit(); }}
          >
            <span className="whitespace-pre text-ink">{promptLine}</span>
            <input
              ref={field}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={sending}
              aria-label="Input for the program"
              placeholder={sending ? '' : 'type a value'}
              className="min-w-[60px] flex-1 border-b border-gold/60 bg-transparent px-1 text-gold caret-gold placeholder:text-ink-dim focus:outline-none disabled:opacity-60"
            />
            {sending
              ? <Loader2 className="ml-2 h-3.5 w-3.5 shrink-0 animate-spin text-gold" aria-label="Running" />
              : (
                <button type="submit" aria-label="Send input" title="Send (Enter)" className="ml-1 grid h-6 w-6 shrink-0 place-items-center rounded text-gold hover:bg-gold/10">
                  <CornerDownLeft className="h-3.5 w-3.5" />
                </button>
              )}
          </form>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-dim">
            <span>The program is waiting for input. Press Enter to send it.</span>
            {onEndInput && (
              <button
                type="button"
                onClick={onEndInput}
                disabled={sending}
                className="rounded border border-line px-1.5 py-px text-ink-muted transition-colors hover:border-gold/40 hover:text-ink disabled:opacity-50"
                title="Close the input (EOF, like Ctrl+D): reads past the end return EOF"
              >
                End input (EOF)
              </button>
            )}
          </div>
        </div>
      ) : finished ? (
        <div className="mt-1 text-ink-dim">Process exited with code {step.err ? 1 : 0}</div>
      ) : (
        <span className="inline-block h-4 w-[7px] translate-y-0.5 animate-blink bg-gold/80" aria-hidden />
      )}
    </div>
  );
}
