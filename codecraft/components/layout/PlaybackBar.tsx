'use client';
import { Pause, Play, SkipBack, SkipForward, StepBack, StepForward } from 'lucide-react';
import type { Playback } from '@/hooks/usePlayback';
import { IconButton } from '@/components/ui/icon-button';
import { Slider } from '@/components/ui/slider';
import { cn, pad2 } from '@/lib/utils';

const SPEEDS = [0.5, 1, 2];

export function PlaybackBar({ pb, title, line }: { pb: Playback; title: string; line: number }) {
  const { step, total, playing, speed } = pb;
  return (
    <footer className="flex h-[52px] shrink-0 items-center gap-2 border-t border-line bg-surface px-2 sm:gap-4 sm:px-3">
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton label="Jump to first step" className="hidden sm:grid" onClick={pb.first} disabled={step === 1}><SkipBack className="h-4 w-4" /></IconButton>
        <IconButton label="Step backward" onClick={pb.prev} disabled={step === 1}><StepBack className="h-4 w-4" /></IconButton>
        <button
          type="button"
          onClick={pb.toggle}
          aria-label={playing ? 'Pause' : step >= total ? 'Replay' : 'Play'}
          title={`${playing ? 'Pause' : step >= total ? 'Replay' : 'Play'} (Space)`}
          className="mx-1 grid h-8 w-8 place-items-center rounded-full bg-gold text-obsidian shadow-[0_4px_14px_-4px_rgba(245,158,11,0.7)] transition hover:bg-gold-soft active:scale-95"
        >
          {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
        </button>
        <IconButton label="Step forward" onClick={pb.next} disabled={step === total}><StepForward className="h-4 w-4" /></IconButton>
        <IconButton label="Jump to last step" className="hidden sm:grid" onClick={pb.last} disabled={step === total}><SkipForward className="h-4 w-4" /></IconButton>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        <span className="w-12 shrink-0 sm:w-14 text-right font-mono text-[12px] tabular-nums">
          <span className="text-gold">{pad2(step)}</span>
          <span className="text-ink-dim">/{total}</span>
        </span>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-[7px] top-1/2 hidden -translate-y-1/2 justify-between sm:flex" aria-hidden>
            {Array.from({ length: total }, (_, i) => (
              <span key={i} className={cn('h-2.5 w-px translate-y-[7px]', i + 1 <= step ? 'bg-gold/50' : 'bg-line-strong')} />
            ))}
          </div>
          <Slider min={1} max={total} step={1} value={[step]} onValueChange={([v]) => pb.setStep(v)} />
        </div>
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
