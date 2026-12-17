import { cn } from '@/lib/utils';

/** An uninitialized value: a dashed "?" (the bytes hold whatever was there before, not a value). */
export function UninitChip({ className }: { className?: string }) {
  return (
    <span
      className={cn('inline-grid h-[18px] min-w-[18px] place-items-center rounded border border-dashed border-ink-dim/70 px-1 text-[11px] italic leading-none text-ink-dim', className)}
      title="Uninitialized: nothing has been written here yet, so it holds leftover garbage"
    >
      ?
    </span>
  );
}
