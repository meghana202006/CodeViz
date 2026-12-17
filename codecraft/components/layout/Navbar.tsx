'use client';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import {
  ArrowLeftRight, ArrowUpDown, Brackets, Check, ChevronDown, ChevronsLeftRight, FileCode2, GitBranch, GitFork, GitMerge, Grid3x3, Hash, Layers,
  Layers3, List, ListX, Loader2, Mic, Network, Play, Repeat2, RotateCw, Scale, Search, Share2, TowerControl, type LucideIcon,
} from 'lucide-react';
import { PRESET_GROUPS, PRESET_LIST, presetMeta } from '@/lib/presets';
import type { PresetId } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';

const ICONS: Record<PresetId, LucideIcon> = {
  array: Brackets,
  'bubble-sort': ArrowUpDown,
  'binary-search': Search,
  'linked-list': List,
  'list-delete': ListX,
  'list-reverse': ArrowLeftRight,
  dlist: ChevronsLeftRight,
  'stack-array': Layers,
  'stack-list': Layers3,
  'queue-circular': RotateCw,
  tree: Network,
  'bst-inorder': GitBranch,
  avl: Scale,
  huffman: GitMerge,
  'graph-bfs': Share2,
  'graph-matrix': Grid3x3,
  'hash-table': Hash,
  factorial: Repeat2,
  fibonacci: GitFork,
  hanoi: TowerControl,
};

type Props = {
  preset: PresetId;
  /** A sample whose trace is being fetched. */
  loadingPreset: PresetId | null;
  fileName: string;
  /** Editor buffer differs from the sample that was loaded. */
  dirty: boolean;
  /** Speech is playing right now (drives the equalizer). */
  speaking: boolean;
  onPresetChange: (p: PresetId) => void;
  voice: boolean;
  onVoiceChange: (v: boolean) => void;
  running: boolean;
  onRun: () => void;
};

function LogoMark() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect width="24" height="24" rx="6" fill="#f59e0b" />
      <path d="M7 8.5h4m2 0h4M7 15.5h4m2 0h4M12 10v4" stroke="#0b1530" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="7" cy="8.5" r="1.6" fill="#0b1530" />
      <circle cx="17" cy="8.5" r="1.6" fill="#0b1530" />
      <circle cx="12" cy="15.5" r="1.6" fill="#0b1530" />
    </svg>
  );
}

function Equalizer() {
  return (
    <span className="flex h-3 items-end gap-[2px]" aria-hidden>
      {[0, 0.2, 0.4].map((d) => (
        <span key={d} className="h-full w-[2px] origin-bottom animate-eq rounded-full bg-gold" style={{ animationDelay: `${d}s` }} />
      ))}
    </span>
  );
}

export function Navbar({ preset, loadingPreset, fileName, dirty, speaking, onPresetChange, voice, onVoiceChange, running, onRun }: Props) {
  const current = presetMeta(preset);
  const CurrentIcon = ICONS[preset];

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-obsidian px-2 sm:gap-3 sm:px-3">
      <div className="flex shrink-0 items-center gap-2 pr-1">
        <LogoMark />
        <span className="hidden text-[14px] font-semibold tracking-tight sm:inline">CodeCraft</span>
      </div>

      <div className="hidden h-5 w-px bg-line sm:block" />

      <div className="hidden h-8 items-center gap-2 rounded-md border border-line bg-surface px-2.5 font-mono text-[12.5px] md:flex">
        <FileCode2 className="h-3.5 w-3.5 text-syn-type" />
        {fileName}
        {dirty && <span className="h-1.5 w-1.5 rounded-full bg-gold" title="Edited since the sample was loaded" />}
      </div>

      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <button aria-label={`Sample program: ${current.label}`} className="group flex h-8 min-w-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-[13px] text-ink transition-colors hover:border-line-strong data-[state=open]:border-gold/50">
            {loadingPreset ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-gold" /> : <CurrentIcon className="h-3.5 w-3.5 shrink-0 text-gold" />}
            <span className="hidden shrink-0 text-ink-dim lg:inline">{current.group} ·</span>
            <span className="truncate">{current.label}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-dim transition-transform group-data-[state=open]:rotate-180" />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content
            align="start"
            sideOffset={6}
            collisionPadding={12}
            className="z-50 max-h-[min(78vh,620px)] w-[min(620px,calc(100vw-24px))] animate-menu-in overflow-y-auto rounded-xl border border-line-strong bg-surface-raised p-2 shadow-2xl shadow-black/60"
          >
            <div className="flex items-baseline justify-between px-2 pb-2 pt-1">
              <span className="text-[12px] font-semibold text-ink">Sample programs</span>
              <span className="text-[11px] text-ink-dim">Layout is detected from memory, as for your own code</span>
            </div>
            {/* Items load on select, not on value change: picking the checked sample again must restore it after edits. */}
            <Dropdown.RadioGroup value={preset} className="gap-x-2 sm:columns-2">
              {PRESET_GROUPS.map((group) => (
                <div key={group} className="mb-2 break-inside-avoid">
                  <Dropdown.Label className="px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-ink-dim">{group}</Dropdown.Label>
                  {PRESET_LIST.filter((item) => item.group === group).map((item) => {
                    const Icon = ICONS[item.id];
                    const loading = loadingPreset === item.id;
                    return (
                      <Dropdown.RadioItem
                        key={item.id}
                        value={item.id}
                        onSelect={() => onPresetChange(item.id)}
                        className="group/item flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 outline-none data-[highlighted]:bg-surface-hover data-[state=checked]:bg-gold/10"
                      >
                        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-surface text-ink-muted group-data-[highlighted]/item:text-ink group-data-[state=checked]/item:border-gold/40 group-data-[state=checked]/item:text-gold">
                          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] text-ink">{item.label}</span>
                          <span className="block truncate text-[11px] text-ink-dim">{item.blurb}</span>
                        </span>
                        <Dropdown.ItemIndicator><Check className="h-3.5 w-3.5 text-gold" /></Dropdown.ItemIndicator>
                      </Dropdown.RadioItem>
                    );
                  })}
                </div>
              ))}
            </Dropdown.RadioGroup>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>

      <div className="min-w-0 flex-1" />

      <label className="flex h-8 shrink-0 cursor-pointer select-none items-center gap-2 rounded-md px-1.5 text-[13px] text-ink-muted transition-colors hover:text-ink sm:px-2">
        <Mic className={cn('h-4 w-4 transition-colors', voice && 'text-gold')} />
        <span className="hidden md:inline">AI voice</span>
        {speaking && <Equalizer />}
        <Switch checked={voice} onCheckedChange={onVoiceChange} aria-label="AI voice assistant" />
      </label>

      <button
        onClick={onRun}
        disabled={running}
        aria-label={running ? 'Tracing' : 'Run trace'}
        className="inline-flex h-8 shrink-0 items-center gap-2 rounded-md bg-gold px-3 text-[13px] sm:px-3.5 font-semibold text-obsidian shadow-[0_6px_18px_-6px_rgba(245,158,11,0.6)] transition hover:bg-gold-soft active:scale-[0.98] disabled:opacity-80"
      >
        {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
        <span className="hidden sm:inline">{running ? 'Tracing' : 'Run Trace'}</span>
        <kbd className="hidden rounded lg:inline border border-obsidian/25 px-1 font-mono text-[10px] font-medium text-obsidian/70">⌘↵</kbd>
      </button>
    </header>
  );
}
