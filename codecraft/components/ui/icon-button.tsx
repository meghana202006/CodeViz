import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & { label: string };

export function IconButton({ label, className, children, ...p }: Props) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn('grid h-8 w-8 place-items-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-35', className)}
      {...p}
    >
      {children}
    </button>
  );
}
