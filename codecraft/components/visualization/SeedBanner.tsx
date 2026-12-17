'use client';

import { Code2, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import type { SeedInfo } from '@/src/utils/runTrace';
import { cn } from '@/lib/utils';

/**
 * Non-blocking note on the stage when CodeCraft generated the inputs (sample stdin, or sample data
 * for a function nothing calls): what it used, the driver it wrote, and a way to change them.
 */
export function SeedBanner({ info, onCustomize, onDismiss, className }: {
  info: SeedInfo;
  onCustomize: () => void;
  onDismiss: () => void;
  className?: string;
}) {
  const [showCode, setShowCode] = useState(false);
  return (
    <div className={cn('pointer-events-none absolute inset-x-0 bottom-12 z-20 flex flex-col items-center gap-1.5 px-3', className)}>
      {showCode && info.harnessCode && (
        <pre
          aria-label="Generated driver"
          className="pointer-events-auto max-h-40 max-w-[min(560px,100%)] overflow-auto rounded-lg border border-stage-line bg-stage-board/95 px-3 py-2 font-mono text-[11px] leading-[1.45] text-ink-muted shadow-lg"
        >
          {info.harnessCode}
        </pre>
      )}
      <div
        role="status"
        className="pointer-events-auto flex max-w-[min(620px,100%)] items-center gap-2 rounded-full border border-sky-400/30 bg-stage-raised/95 py-1 pl-2.5 pr-1 text-[11.5px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.9)] backdrop-blur"
      >
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-sky-300" aria-hidden />
        <span className="shrink-0 text-ink-dim">{info.auto ? 'Sample inputs' : 'Your inputs'}</span>
        <span className="min-w-0 truncate font-mono text-ink" title={info.summary}>{info.summary}</span>
        {info.harnessCode && (
          <button
            type="button"
            onClick={() => setShowCode((on) => !on)}
            aria-pressed={showCode}
            title={showCode ? 'Hide the generated main()' : 'Show the generated main()'}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-ink-dim transition-colors hover:bg-stage-line/60 hover:text-ink"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span className="sr-only">Generated main()</span>
          </button>
        )}
        <button
          type="button"
          onClick={onCustomize}
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sky-400/15 px-2.5 py-1 font-medium text-sky-200 transition-colors hover:bg-sky-400/25"
        >
          <SlidersHorizontal className="h-3 w-3" aria-hidden />
          Customize Inputs
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Hide sample inputs note"
          className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-ink-dim transition-colors hover:bg-stage-line/60 hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
