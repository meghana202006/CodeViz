'use client';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '@/lib/utils';

export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...p }: ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return <TabsPrimitive.List className={cn('flex items-center', className)} {...p} />;
}

export function TabsTrigger({ className, ...p }: ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'relative inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap px-3 text-[13px] text-ink-muted transition-colors hover:text-ink',
        'after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:origin-left after:scale-x-0 after:rounded-full after:bg-gold after:transition-transform after:duration-200',
        'data-[state=active]:text-ink data-[state=active]:after:scale-x-100',
        className,
      )}
      {...p}
    />
  );
}

/** forceMount keeps each pane's state (stdin text, chat scroll) alive while hidden. */
export function TabsContent({ className, ...p }: ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      forceMount
      className={cn('min-h-0 flex-1 flex-col overflow-hidden outline-none data-[state=active]:flex data-[state=inactive]:hidden', className)}
      {...p}
    />
  );
}
