'use client';

import { RotateCcw, StepForward } from 'lucide-react';
import { cn } from '@/lib/utils';

type Props = {
  /** The source line the run is stopped on. */
  line: number;
  /** The run is on its last step: nothing is left to step over. */
  finished: boolean;
  /** The last step is a scanf that waits for a value typed in the Console. */
  waiting?: boolean;
  /** Breakpoints were set but the run never reached one. */
  missed: boolean;
  onStepOver: () => void;
  onReset: () => void;
};

const button =
  'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45';

/**
 * Debug toolbar under the editor's file bar, like an IDE's: where the run is stopped, Step Over (F10)
 * and Reset (back to the first breakpoint). It only exists while a run with breakpoints is on screen.
 */
export function DebugBar({ line, finished, waiting = false, missed, onStepOver, onReset }: Props) {
  return (
    <div role="toolbar" aria-label="Debugger" className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
      <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', missed ? 'bg-ink-dim' : finished ? 'bg-ok' : 'bg-danger')} aria-hidden="true" />
      <span className="min-w-0 truncate text-[12px] text-ink-muted" role="status">
        {missed ? 'No breakpoint was reached: the program ran to the end'
          : waiting ? <>Waiting for input at line <span className="font-mono text-ink">{line}</span>: type it in the Console</>
            : finished ? 'Program finished'
              : <>Paused at line <span className="font-mono text-ink">{line}</span></>}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {!missed && (
          <>
            <button
              type="button"
              onClick={onStepOver}
              disabled={finished}
              aria-keyshortcuts="F10"
              title="Step Over (F10): run this line and stop on the next one; on a function call, stop on its first line"
              className={cn(button, 'border-gold/50 bg-gold/10 text-gold hover:bg-gold/20')}
            >
              <StepForward className="h-3.5 w-3.5" />
              Step Over
            </button>
          </>
        )}
        <button
          type="button"
          onClick={onReset}
          title={missed ? 'Back to the first step' : 'Reset: go back and stop at the first breakpoint again'}
          className={cn(button, 'border-line-strong text-ink-muted hover:border-ink-dim hover:text-ink')}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
      </div>
    </div>
  );
}
