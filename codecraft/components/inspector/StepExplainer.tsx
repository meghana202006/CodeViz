import { ArrowRight, Sparkles } from 'lucide-react';
import { CodeLine } from '@/lib/highlight';
import type { Step } from '@/lib/types';
import { pad2 } from '@/lib/utils';

type Props = {
  step: Step;
  index: number;
  total: number;
  next?: Step;
  source: string;
  /** Alex's spoken line for this step (Gemini), when voice is on and it has been written. */
  narration?: string;
  onAsk: (q: string) => void;
};

export function StepExplainer({ step, index, total, next, source, narration, onAsk }: Props) {
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      <div>
        <div className="mb-1 font-mono text-[11.5px] text-gold">Step {pad2(index)} of {total}</div>
        <h3 className="text-[16px] font-semibold tracking-tight">{step.title}</h3>
        <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-6 text-ink-muted">{step.detail}</p>
        {narration && (
          <p className="mt-2 flex max-w-[62ch] gap-2 rounded-md border border-gold/25 bg-gold/5 px-2.5 py-1.5 text-[13px] leading-5 text-ink">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gold" aria-hidden="true" />
            <span><span className="sr-only">Alex says: </span>{narration}</span>
          </p>
        )}
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-obsidian">
        <div className="border-b border-line px-3 py-1 text-[11.5px] text-ink-dim">Running line {step.line}</div>
        <div className="overflow-x-auto whitespace-pre px-3 py-2 font-mono text-[12.5px] text-ink"><CodeLine text={source.trim()} /></div>
      </div>

      {next && (
        <div className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12.5px]">
          <span className="text-ink-dim">Up next</span>
          <ArrowRight className="h-3.5 w-3.5 text-ink-dim" />
          <span className="truncate text-ink">{next.title}</span>
          <span className="ml-auto shrink-0 font-mono text-[11px] text-ink-dim">Line {next.line}</span>
        </div>
      )}

      <button
        type="button"
        onClick={() => onAsk(`Why does "${step.title}" happen here?`)}
        className="inline-flex items-center gap-2 rounded-md border border-gold/30 bg-gold/10 px-3 py-1.5 text-[12.5px] text-gold transition-colors hover:bg-gold/15"
      >
        <Sparkles className="h-3.5 w-3.5" />
        Ask the mentor about this step
      </button>
    </div>
  );
}
