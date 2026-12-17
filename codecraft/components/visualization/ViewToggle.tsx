'use client';
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import { Network, Share2, Sparkles, type LucideIcon } from 'lucide-react';
import type { ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';

export const glass = 'rounded-lg border border-stage-line bg-stage-card/90 shadow-lg shadow-black/30 backdrop-blur';

const VIEWS: { id: ViewMode; label: string; icon: LucideIcon; hint: string }[] = [
  { id: 'auto', label: 'Auto', icon: Sparkles, hint: 'Detect arrays, lists, trees and graphs and lay each one out its own way' },
  { id: 'graph', label: 'Graph', icon: Share2, hint: 'Force-directed layout for every structure' },
  { id: 'calls', label: 'Calls', icon: Network, hint: 'Function-call tree: every call, its arguments and what it returned (recursion tree)' },
];

export function ViewToggle({ view, onViewChange }: { view: ViewMode; onViewChange: (view: ViewMode) => void }) {
  return (
    <ToggleGroup.Root
      type="single"
      value={view}
      onValueChange={(value) => value && onViewChange(value as ViewMode)}
      aria-label="Visualization view"
      className={cn(glass, 'flex p-0.5')}
    >
      {VIEWS.map(({ id, label, icon: Icon, hint }) => (
        <ToggleGroup.Item
          key={id}
          value={id}
          title={hint}
          className="flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] text-ink-muted transition-colors hover:text-ink data-[state=on]:bg-gold/15 data-[state=on]:text-gold"
        >
          <Icon className="h-3.5 w-3.5" />
          {label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
