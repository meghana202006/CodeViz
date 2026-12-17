'use client';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

export type DrawerTab = { id: string; label: string; hint?: string; icon: LucideIcon; dot?: boolean; content: ReactNode;
  /** A number next to the label (problems to fix), in the colour of the worst one. */
  count?: { value: number; tone: 'danger' | 'warn' };
};

type Props = {
  tabs: DrawerTab[];
  value: string;
  onValueChange: (id: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  basis: string; // open size as a flex-basis, e.g. '35%'
  /** True while a resize handle is dragging this drawer: follow the pointer without easing. */
  resizing?: boolean;
  className?: string;
};

/** Collapsible, tabbed panel docked to the bottom of a column. Animates flex-basis. */
export function TabbedDrawer({ tabs, value, onValueChange, open, onOpenChange, basis, resizing, className }: Props) {
  return (
    <Tabs
      value={value}
      onValueChange={(id) => { onValueChange(id); if (!open) onOpenChange(true); }}
      className={cn(
        'flex shrink-0 grow-0 flex-col overflow-hidden border-t border-line bg-surface',
        !resizing && 'transition-[flex-basis] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
        className,
      )}
      style={{ flexBasis: open ? basis : 37 }}
    >
      <div className="flex h-9 shrink-0 items-center border-b border-line pr-1.5">
        <TabsList className="min-w-0 self-stretch overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              <t.icon className="h-3.5 w-3.5" />
              {t.label}
              {t.hint && <span className="hidden font-mono text-[10.5px] text-ink-dim lg:inline">{t.hint}</span>}
              {t.dot && <span className="h-1.5 w-1.5 rounded-full bg-gold" />}
              {t.count && t.count.value > 0 && (
                <span className={cn('min-w-[18px] rounded-full px-1 text-center text-[11px] font-semibold leading-[18px] text-obsidian', t.count.tone === 'danger' ? 'bg-danger' : 'bg-warn')}>
                  {t.count.value}
                </span>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          aria-label={open ? 'Collapse panel' : 'Expand panel'}
          className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform duration-300', !open && 'rotate-180')} />
        </button>
      </div>
      <div className={cn('flex min-h-0 flex-1 flex-col', !open && 'invisible')}>
        {tabs.map((t) => (
          <TabsContent key={t.id} value={t.id}>{t.content}</TabsContent>
        ))}
      </div>
    </Tabs>
  );
}
