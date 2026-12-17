'use client';

import { Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SeedRequest } from '@/src/utils/runTrace';
import { isTypeable } from '@/lib/seedDriver';
import { cn } from '@/lib/utils';

type Props = {
  request: SeedRequest;
  /** Values to start from (the learner's own, on "Customize Inputs" or after a value was refused). */
  initial?: Record<string, string>;
  busy: boolean;
  /** The values the learner typed. Required fields are never filled in for them. */
  onSubmit: (values: Record<string, string>) => void;
  onClose: () => void;
};

/**
 * Asks for a function's inputs before it runs on its own: one field per parameter, empty until the
 * learner types a value. Nothing is made up, so the run button waits for every required field.
 * Output buffers and a length after an array may stay empty; struct values and other pointers are
 * shown but not editable (always zero / NULL).
 */
export function SeedPopover({ request, initial, busy, onSubmit, onClose }: Props) {
  const [values, setValues] = useState<Record<string, string>>(() => initial ?? {});
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, [request.function]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const firstEditable = request.params.findIndex((param) => isTypeable(param.kind));
  const missing = request.params.filter((param) => param.required && !values[param.name]?.trim());
  const ready = missing.length === 0;
  return (
    <div
      role="dialog"
      aria-label={`Inputs for ${request.function}()`}
      className="absolute inset-x-3 top-10 z-40 mx-auto max-w-[460px] animate-menu-in rounded-xl border border-gold/40 bg-surface-raised p-3 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)]"
    >
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold text-ink">
            Run <span className="font-mono text-gold">{request.function}()</span> on its own
          </h3>
          <p className="mt-0.5 text-[11.5px] leading-4 text-ink-dim">
            Nothing calls it with data yet. Enter the inputs to run it with.
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-ink-dim transition-colors hover:bg-line/60 hover:text-ink">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && ready) onSubmit(values);
        }}
        className="space-y-1.5"
      >
        {request.params.map((param, i) => {
          const fixed = !isTypeable(param.kind);
          return (
            <label key={param.name} className="grid grid-cols-[minmax(0,110px)_1fr] items-center gap-2">
              <span className="truncate font-mono text-[12px] text-ink" title={param.type}>
                {param.name}
                {param.required && <span className="text-gold" aria-hidden="true">*</span>}
                <span className="ml-1 text-[10.5px] text-ink-dim">{param.type}</span>
              </span>
              <input
                ref={i === firstEditable ? first : undefined}
                type="text"
                required={param.required}
                aria-required={param.required}
                disabled={fixed || busy}
                value={values[param.name] ?? ''}
                placeholder={param.hint}
                onChange={(event) => setValues((current) => ({ ...current, [param.name]: event.target.value }))}
                className={cn(
                  'h-7 w-full rounded-md border border-line bg-obsidian px-2 font-mono text-[12px] text-ink outline-none transition-colors placeholder:text-ink-dim/70 focus:border-gold/60',
                  fixed && 'opacity-60',
                )}
              />
            </label>
          );
        })}
        {request.error && <p className="pt-0.5 text-[11.5px] text-danger" role="alert">{request.error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1.5">
          {!ready && (
            <span className="mr-auto text-[11px] text-ink-dim">
              <span className="text-gold">*</span> Enter {missing.map((param) => param.name).join(', ')}
            </span>
          )}
          <button
            type="submit"
            disabled={busy || !ready}
            className="inline-flex items-center gap-1.5 rounded-md bg-gold px-2.5 py-1 text-[12px] font-semibold text-obsidian transition-colors hover:bg-gold/90 disabled:opacity-50"
          >
            <Play className="h-3 w-3" />
            {busy ? 'Running...' : 'Run with these inputs'}
          </button>
        </div>
      </form>
    </div>
  );
}
