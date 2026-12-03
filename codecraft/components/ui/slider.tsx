'use client';
import * as SliderPrimitive from '@radix-ui/react-slider';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/utils';

export function Slider({ className, ...p }: ComponentPropsWithoutRef<typeof SliderPrimitive.Root>) {
  return (
    <SliderPrimitive.Root className={cn('relative flex h-6 w-full touch-none select-none items-center', className)} {...p}>
      <SliderPrimitive.Track className="relative h-1 grow overflow-hidden rounded-full bg-line-strong">
        <SliderPrimitive.Range className="absolute h-full bg-gold" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        aria-label="Timeline"
        className="block h-3.5 w-3.5 rounded-full border-2 border-gold bg-obsidian shadow-[0_0_0_4px_rgba(245,158,11,0.12)] transition-shadow hover:shadow-[0_0_0_6px_rgba(245,158,11,0.2)]"
      />
    </SliderPrimitive.Root>
  );
}
