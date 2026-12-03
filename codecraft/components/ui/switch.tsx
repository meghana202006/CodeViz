'use client';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/utils';

export function Switch({ className, ...p }: ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border border-line-strong bg-surface transition-colors',
        'data-[state=checked]:border-gold/60 data-[state=checked]:bg-gold/20',
        className,
      )}
      {...p}
    >
      <SwitchPrimitive.Thumb className="block h-3 w-3 translate-x-[3px] rounded-full bg-ink-muted transition-transform data-[state=checked]:translate-x-[17px] data-[state=checked]:bg-gold" />
    </SwitchPrimitive.Root>
  );
}
