'use client';
/**
 * Recursion dock: lives under the data-structure canvas when a program both recurses and builds
 * a structure (recursive BST insert, DFS). The structure keeps the stage; recursion is one glance away.
 *
 * - Closed: a 40px bar with the live call stack as a breadcrumb (main › insert(→50, 30) › …).
 *   Crumbs slide in on a call and drop off on a return; a returning call flashes "↩ value".
 * - Open: a resizable sheet with the full recursion tree. The bar stays as its header, so the
 *   caption, depth and stack live in one place and the tree canvas below is only the tree.
 */
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronUp, Network } from 'lucide-react';
import { useMemo, type RefObject } from 'react';
import type { TraceFrame } from '@/lib/trace';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { cn } from '@/lib/utils';
import { callCaption, callStatusAt, openCallsAt, retText, type CallNode, type CallTree } from '@/src/renderer/callTree';
import { RecursionStage } from './RecursionStage';

const BAR_H = 40;
const MAX_CRUMBS = 4;
const SPRING = { type: 'spring', stiffness: 420, damping: 32 } as const;

type Props = {
  frames: TraceFrame[];
  tree: CallTree;
  /** 1-based playback index. */
  index: number;
  speed: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Open height as a fraction of `container`. */
  height: number;
  onHeightChange: (fraction: number) => void;
  container: RefObject<HTMLElement>;
  resizing: boolean;
  onResizingChange: (resizing: boolean) => void;
};

type Crumb = { node: CallNode } | { gap: number };

export function RecursionDock({
  frames, tree, index, speed, open, onOpenChange, height, onHeightChange, container, resizing, onResizingChange,
}: Props) {
  const at = Math.max(0, Math.min(frames.length - 1, index - 1));
  const stack = useMemo(() => openCallsAt(tree, at), [tree, at]);
  const statuses = useMemo(() => callStatusAt(tree, at), [tree, at]);
  const caption = callCaption(tree, at, frames);
  const depth = stack.length;
  const top = stack[stack.length - 1];
  const returning = top && statuses[top.id] === 'returning';
  const returned = returning && top.end !== null ? retText(top.ret, frames[top.end]) : undefined;

  // main … last three calls: the deep end of the stack is what matters.
  const crumbs: Crumb[] = stack.length > MAX_CRUMBS
    ? [{ node: stack[0] }, { gap: stack.length - MAX_CRUMBS }, ...stack.slice(-(MAX_CRUMBS - 1)).map((node) => ({ node }))]
    : stack.map((node) => ({ node }));

  return (
    <section
      className={cn(
        'relative flex shrink-0 flex-col border-t border-line bg-surface/60',
        !resizing && 'transition-[flex-basis] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]',
      )}
      style={{ flexBasis: open ? `${(height * 100).toFixed(2)}%` : BAR_H }}
      aria-label="Recursion"
    >
      {open && (
        <ResizeHandle
          axis="y" container={container} value={height} min={0.22} max={0.75}
          onChange={onHeightChange} onDraggingChange={onResizingChange}
          label="Resize recursion tree" className="absolute -top-[4px] left-0"
        />
      )}

      <div className="flex shrink-0 items-center gap-2 px-2" style={{ height: BAR_H }}>
        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          aria-controls="recursion-sheet"
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-ink hover:bg-surface-hover"
          title={open ? 'Hide the recursion tree' : 'Show the recursion tree'}
        >
          <Network className="h-3.5 w-3.5 text-gold" />
          Recursion
          <span className="rounded-full border border-line-strong px-1.5 font-mono text-[10.5px] leading-[16px] text-ink-muted">
            depth <span className="text-gold">{depth}</span>
          </span>
        </button>

        {/* Live call stack: outermost on the left, the running call on the right */}
        <ol className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden font-mono text-[11.5px]" aria-label="Call stack">
          <AnimatePresence initial={false} mode="popLayout">
            {crumbs.map((crumb, i) => {
              const key = 'gap' in crumb ? 'gap' : crumb.node.id;
              const last = i === crumbs.length - 1;
              return (
                <motion.li
                  key={key}
                  layout
                  // The running call never truncates; older calls give way first.
                  className={cn('flex items-center gap-1', last || i === 0 || 'gap' in crumb ? 'shrink-0' : 'min-w-[3.25rem] shrink')}
                  initial={{ opacity: 0, x: 14 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, y: 8, transition: { duration: 0.18 } }}
                  transition={SPRING}
                >
                  {i > 0 && <span aria-hidden className="text-ink-dim">›</span>}
                  {'gap' in crumb ? (
                    <span className="text-ink-dim" title={`${crumb.gap} more calls`}>…{crumb.gap}</span>
                  ) : (
                    <span
                      className={cn(
                        'min-w-0 truncate rounded-md border px-1.5 leading-[20px]',
                        last && returning ? 'border-ok/70 bg-ok/15 text-ok'
                          : last ? 'border-gold/70 bg-gold/15 text-gold-soft'
                            : 'border-transparent text-ink-muted',
                      )}
                      title={`${crumb.node.fn}(${crumb.node.params.map((name, k) => `${name} = ${crumb.node.args[k]}`).join(', ')})`}
                    >
                      <span className={last ? undefined : 'text-syn-fn'}>{crumb.node.fn}</span>({crumb.node.args.join(', ')})
                      {last && returned !== undefined && <span className="ml-1 font-semibold">↩ {returned}</span>}
                    </span>
                  )}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ol>

        {open && caption && (
          <span className="hidden max-w-[38%] shrink truncate text-[11.5px] text-ink-muted 2xl:block" aria-live="polite">{caption}</span>
        )}

        <button
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-label={open ? 'Hide recursion tree' : 'Show recursion tree'}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-hover hover:text-ink"
        >
          <ChevronUp className={cn('h-4 w-4 transition-transform duration-300', open && 'rotate-180')} />
        </button>
      </div>

      <div id="recursion-sheet" className="min-h-0 flex-1 border-t border-line" hidden={!open}>
        {open && <RecursionStage frames={frames} tree={tree} index={index} speed={speed} compact />}
      </div>
    </section>
  );
}
