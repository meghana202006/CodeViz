'use client';
import { Expand, Pause, Play, Shrink, SkipBack, SkipForward, StepBack, StepForward, X } from 'lucide-react';
import type { Playback } from '@/hooks/usePlayback';
import { IconButton } from '@/components/ui/icon-button';
import { Slider } from '@/components/ui/slider';
import { cn, pad2 } from '@/lib/utils';

const SPEEDS = [0.5, 1, 2];

export type SelectionPill = {
  startLine: number;
  endLine: number;
  passIndex: number;
  totalPasses: number;
  stepInPass: number;
  passStepCount: number;
  unreached?: boolean;
  /** Inside the window but on another line (a helper the selection calls, the loop header). */
  outside?: boolean;
};

export function PlaybackBar({
  pb,
  title,
  line,
  selectionPill,
  onClearSelection,
  fullRun,
  onToggleFullRun,
}: {
  pb: Playback;
  title: string;
  line: number;
  selectionPill?: SelectionPill | null;
  onClearSelection?: () => void;
  /** Visualize Selection: whether playback covers the whole run instead of the selection window. */
  fullRun?: boolean;
  onToggleFullRun?: () => void;
}) {
  const { step, total, playing, speed, min, max } = pb;
  const empty = total <= 0;
  // Positions are counted inside the window (the whole run when there is none).
  const position = empty ? 0 : step - min + 1;
  const count = empty ? 0 : max - min + 1;
  const lineRangeLabel = selectionPill
    ? selectionPill.startLine === selectionPill.endLine
      ? `Line ${selectionPill.startLine}`
      : `Lines ${selectionPill.startLine}–${selectionPill.endLine}`
    : '';
  return (
    <footer className="flex h-[52px] shrink-0 items-center gap-2 border-t border-line bg-surface px-2 sm:gap-4 sm:px-3">
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton label="Jump to first step" className="hidden sm:grid" onClick={pb.first} disabled={empty || step <= min}><SkipBack className="h-4 w-4" /></IconButton>
        <IconButton label="Step backward" onClick={pb.prev} disabled={empty || step <= min}><StepBack className="h-4 w-4" /></IconButton>
        <button
          type="button"
          onClick={pb.toggle}
          disabled={empty}
          aria-label={playing ? 'Pause' : step >= max ? 'Replay' : 'Play'}
          title={`${playing ? 'Pause' : step >= max ? 'Replay' : 'Play'} (Space)`}
          className="mx-1 grid h-8 w-8 place-items-center rounded-full bg-gold text-obsidian shadow-[0_4px_14px_-4px_rgba(245,158,11,0.7)] transition hover:bg-gold-soft active:scale-95 disabled:opacity-40"
        >
          {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
        </button>
        <IconButton label="Step forward" onClick={pb.next} disabled={empty || step >= max}><StepForward className="h-4 w-4" /></IconButton>
        <IconButton label="Jump to last step" className="hidden sm:grid" onClick={pb.last} disabled={empty || step >= max}><SkipForward className="h-4 w-4" /></IconButton>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        <span className="w-12 shrink-0 sm:w-14 text-right font-mono text-[12px] tabular-nums">
          <span className="text-gold">{pad2(position)}</span>
          <span className="text-ink-dim">/{count}</span>
        </span>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-[7px] top-1/2 hidden -translate-y-1/2 justify-between sm:flex" aria-hidden>
            {Array.from({ length: count }, (_, i) => (
              <span key={i} className={cn('h-2.5 w-px translate-y-[7px]', i + 1 <= position ? 'bg-gold/50' : 'bg-line-strong')} />
            ))}
          </div>
          <Slider
            min={empty ? 0 : min}
            max={Math.max(1, max)}
            step={1}
            disabled={empty}
            value={[empty ? 0 : step]}
            onValueChange={([v]) => { if (!empty) pb.setStep(v); }}
          />
        </div>
        {selectionPill && (
          <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-gold/40 bg-gold/10 px-2.5 py-0.5 font-mono text-[11px] text-gold">
            <span>
              {lineRangeLabel}
              {selectionPill.unreached
                ? ' • Not executed'
                : selectionPill.outside
                  ? ' • Between passes'
                  : ` • Pass ${selectionPill.passIndex}/${selectionPill.totalPasses} • Step ${selectionPill.stepInPass}/${selectionPill.passStepCount}`}
            </span>
            {onToggleFullRun && !selectionPill.unreached && (
              <button
                type="button"
                onClick={onToggleFullRun}
                aria-pressed={Boolean(fullRun)}
                aria-label={fullRun ? 'Play only the selected lines' : 'Show full execution'}
                title={fullRun ? 'Play only the selected lines' : 'Show full execution'}
                className="ml-0.5 inline-flex items-center gap-1 rounded-full px-1.5 py-px font-sans text-[10.5px] text-gold/80 transition hover:bg-gold/20 hover:text-gold"
              >
                {fullRun ? <Shrink className="h-3 w-3" /> : <Expand className="h-3 w-3" />}
                <span className="hidden lg:inline">{fullRun ? 'Selection only' : 'Full run'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClearSelection}
              aria-label="Exit selection focus"
              title="Exit selection focus"
              className="grid h-4 w-4 place-items-center rounded-full text-gold/80 transition hover:bg-gold/20 hover:text-gold"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        <span className="hidden w-[230px] shrink-0 truncate text-[12.5px] text-ink-muted xl:block" title={title}>
          <span className="mr-2 font-mono text-[11.5px] text-ink-dim">Line {line}</span>
          {title}
        </span>
      </div>

      <div role="group" aria-label="Playback speed" className="hidden shrink-0 items-center rounded-md border border-line bg-obsidian p-0.5 md:flex">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={speed === s}
            onClick={() => pb.setSpeed(s)}
            className={cn('h-6 rounded px-2 font-mono text-[11.5px] tabular-nums transition-colors', speed === s ? 'bg-gold/15 text-gold' : 'text-ink-muted hover:text-ink')}
          >
            {s}x
          </button>
        ))}
      </div>
    </footer>
  );
}
