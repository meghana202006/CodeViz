'use client';
/**
 * Recursion tree: every function call is a node, laid out once for the whole trace
 * (src/renderer/callTree.ts), so calls appear in place as they start and never jump.
 *
 * - running call: gold, with a soft pulse; the path from main down to it (= the call stack) is gold
 * - waiting call: on the stack, waiting for a child to return
 * - returning call: its return value flies up the edge into the caller
 * - returned call: green, with its value in a badge
 * A call-stack rail on the left pushes and pops plates in step with the tree.
 */
import { AnimatePresence, motion } from 'framer-motion';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { TraceFrame } from '@/lib/trace';
import type { ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';
import {
  CALL_H, callCaption, callStatusAt, openCallsAt, retText, type CallNode, type CallStatus, type CallTree,
} from '@/src/renderer/callTree';
import { glass, ViewToggle } from './ViewToggle';

const SPRING = { type: 'spring', stiffness: 300, damping: 28 } as const;
const PAD = { top: 26, left: 32, right: 32, bottom: 30 };
const RAIL_W = 176;
const COLORS = { gold: '#f59e0b', ok: '#5ec28f', line: '#2f3643', dim: '#5f6978' };

type Props = {
  frames: TraceFrame[];
  tree: CallTree;
  /** 1-based playback index. */
  index: number;
  speed: number;
  /** Full stage: shows the view toggle. Compact: a panel under the memory view. */
  view?: ViewMode;
  onViewChange?: (view: ViewMode) => void;
  compact?: boolean;
};

function edgePath(parent: CallNode, child: CallNode) {
  const x1 = parent.x + PAD.left;
  const y1 = parent.y + CALL_H + PAD.top;
  const x2 = child.x + PAD.left;
  const y2 = child.y + PAD.top;
  const mid = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2}`;
}

function CallBox({ node, status, ret, fresh }: { node: CallNode; status: CallStatus; ret?: string; fresh: boolean }) {
  const done = status === 'done' || status === 'returning';
  return (
    <motion.div
      className="absolute left-0 top-0 font-mono"
      style={{ x: node.x - node.w / 2 + PAD.left, y: node.y + PAD.top, width: node.w, height: CALL_H }}
      initial={fresh ? { opacity: 0, scale: 0.6 } : false}
      animate={{ opacity: status === 'done' ? 0.92 : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.7, transition: { duration: 0.2 } }}
      transition={{ opacity: { duration: 0.25 }, scale: SPRING }}
      title={`${node.fn}(${node.params.map((name, i) => `${name} = ${node.args[i]}`).join(', ')})${ret !== undefined ? ` returned ${ret}` : ''} · call #${node.order}`}
    >
      {status === 'active' && (
        <span aria-hidden className="absolute -inset-1 rounded-[14px] border-2 border-gold/50 motion-safe:animate-ping" style={{ animationDuration: '1.6s' }} />
      )}
      <div
        className={cn(
          'relative flex h-full items-center justify-center whitespace-nowrap rounded-xl border-2 px-3 text-[13px] font-semibold shadow-[0_10px_24px_-14px_rgba(0,0,0,0.95)] transition-[background-color,border-color,color,box-shadow] duration-300',
          status === 'active' && 'border-gold bg-gold/15 text-gold-soft shadow-[0_0_0_4px_rgba(245,158,11,0.16)]',
          status === 'waiting' && 'border-point/60 bg-surface-raised text-ink',
          status === 'returning' && 'border-ok bg-ok/15 text-ok shadow-[0_0_0_4px_rgba(94,194,143,0.18)]',
          status === 'done' && 'border-ok/45 bg-surface text-ink-muted',
        )}
      >
        <span className="text-syn-fn">{node.fn}</span>
        <span className="text-ink-dim">(</span>
        <span className={status === 'active' ? 'text-gold-soft' : status === 'done' ? 'text-ink-muted' : 'text-syn-number'}>{node.args.join(', ')}</span>
        <span className="text-ink-dim">)</span>
      </div>
      <span className="absolute -left-1.5 -top-2 rounded-full border border-line-strong bg-obsidian px-1 text-[9px] leading-[13px] text-ink-dim">
        {node.order}
      </span>
      {done && ret !== undefined && (
        <motion.span
          className={cn(
            'absolute -right-2 -top-2.5 rounded-full border px-1.5 text-[10.5px] font-semibold leading-[16px]',
            status === 'returning' ? 'border-ok bg-ok text-obsidian' : 'border-ok/50 bg-obsidian text-ok',
          )}
          initial={{ opacity: 0, scale: 0.4 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={SPRING}
        >
          = {ret}
        </motion.span>
      )}
      {status === 'waiting' && (
        <span className="absolute -bottom-[15px] left-1/2 -translate-x-1/2 whitespace-nowrap text-[9px] uppercase tracking-wider text-point/70">waiting</span>
      )}
    </motion.div>
  );
}

export function RecursionStage({ frames, tree, index, speed, view, onViewChange, compact = false }: Props) {
  const at = Math.max(0, Math.min(frames.length - 1, index - 1));
  const frame = frames[at];
  const statuses = useMemo(() => callStatusAt(tree, at), [tree, at]);
  const previous = useMemo(() => (at > 0 ? callStatusAt(tree, at - 1) : null), [tree, at]);
  const open = useMemo(() => openCallsAt(tree, at), [tree, at]);
  const caption = callCaption(tree, at, frames) ?? frame?.annotation?.title ?? null;
  const visible = tree.nodes.filter((_, i) => statuses[i] !== 'hidden');
  const active = tree.nodes.find((_, i) => statuses[i] === 'active' || statuses[i] === 'returning');
  const calls = visible.length;
  const depth = open.length ? open[open.length - 1].depth + 1 : 0;
  const reduce = useRef(false);
  useEffect(() => { reduce.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches; }, []);

  // The return value shown for each call (addresses read as the node they point at).
  const rets = useMemo(
    () => tree.nodes.map((node) => (node.end !== null ? retText(node.ret, frames[node.end]) : undefined)),
    [tree, frames],
  );

  /* --- camera: fit the calls made so far; very large trees follow the running call */
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 400 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const showRail = !compact && size.width >= 560;
  const railW = showRail ? RAIL_W : 0;
  const top = compact ? 14 : 92;
  const availW = Math.max(120, size.width - railW - 24);
  const availH = Math.max(80, size.height - top - (compact ? 16 : 44));
  const bounds = visible.reduce(
    (acc, node) => ({
      minX: Math.min(acc.minX, node.x - node.w / 2), maxX: Math.max(acc.maxX, node.x + node.w / 2),
      maxY: Math.max(acc.maxY, node.y + CALL_H),
    }),
    { minX: Infinity, maxX: -Infinity, maxY: 0 },
  );
  const boundsW = Number.isFinite(bounds.minX) ? bounds.maxX - bounds.minX + PAD.left + PAD.right : 200;
  const boundsH = bounds.maxY + PAD.top + PAD.bottom;
  let scale = Math.min(1.1, availW / boundsW, availH / boundsH);
  let originX = (Number.isFinite(bounds.minX) ? bounds.minX : 0);
  let fitX = 12 + (availW - boundsW * scale) / 2 - originX * scale;
  if (scale < 0.55 && active) {
    // Too many calls to read at once: keep a readable zoom and follow the running call.
    scale = 0.55;
    originX = active.x + PAD.left;
    fitX = 12 + availW / 2 - originX * scale;
  }
  const fit = { scale, x: fitX, y: top + Math.max(0, (availH - boundsH * scale) / 2) };
  const [manual, setManual] = useState<{ scale: number; x: number; y: number } | null>(null);
  const camera = manual ?? fit;
  const drag = useRef<{ x: number; y: number; cam: typeof camera } | null>(null);
  const zoomBy = (factor: number) => setManual((current) => {
    const base = current ?? fit;
    const next = Math.min(2.5, Math.max(0.2, base.scale * factor));
    const cx = (size.width - railW) / 2;
    const cy = size.height / 2;
    return { scale: next, x: cx - ((cx - base.x) * next) / base.scale, y: cy - ((cy - base.y) * next) / base.scale };
  });

  const flightMs = 700 / speed;
  const worldW = tree.width + PAD.left + PAD.right;
  const worldH = tree.height + PAD.top + PAD.bottom;

  return (
    <div
      ref={stageRef}
      className="relative h-full w-full touch-none overflow-hidden bg-obsidian [background-image:radial-gradient(#222731_1px,transparent_1px)] [background-size:20px_20px]"
      onWheel={(event) => zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1)}
      onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
        if ((event.target as HTMLElement).closest('button,[role="group"]')) return;
        drag.current = { x: event.clientX, y: event.clientY, cam: camera };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const { x, y, cam } = drag.current;
        setManual({ scale: cam.scale, x: cam.x + event.clientX - x, y: cam.y + event.clientY - y });
      }}
      onPointerUp={() => { drag.current = null; }}
    >
      {/* Header: view switch and live stats. In the dock (compact) the dock bar carries them. */}
      {!compact && (
        <>
          {view && onViewChange && <div className="absolute left-3 top-3 z-20"><ViewToggle view={view} onViewChange={onViewChange} /></div>}
          <div className={cn(glass, 'absolute right-3 top-3 z-20 flex items-center gap-2.5 px-2.5 py-1 font-mono text-[11px] text-ink-muted')}>
            <span>calls <span className="text-ink">{calls}</span></span>
            <span className="h-3 w-px bg-line" />
            <span>depth <span className="text-gold">{depth}</span>/<span className="text-ink">{tree.maxDepth + 1}</span></span>
            {tree.recursiveFns.length > 0 && (
              <>
                <span className="hidden h-3 w-px bg-line sm:block" />
                <span className="hidden sm:inline">recursive <span className="text-syn-fn">{tree.recursiveFns.join(', ')}</span></span>
              </>
            )}
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-14 z-20 grid justify-items-center px-4" aria-live="polite">
            <AnimatePresence initial={false}>
              {caption && (
                <motion.p
                  key={caption}
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 6 }}
                  transition={{ duration: 0.2 }}
                  className={cn(glass, 'col-start-1 row-start-1 max-w-[min(680px,100%)] truncate rounded-full px-3.5 py-1 text-center font-mono text-[12.5px] text-ink')}
                >
                  <span className="mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full bg-gold align-middle" />
                  {caption}
                </motion.p>
              )}
            </AnimatePresence>
          </div>
        </>
      )}

      {tree.nodes.length === 0 && (
        <p className="absolute inset-0 grid place-items-center px-6 text-center text-[12.5px] text-ink-dim">
          No function calls yet. Each call appears here as a node; recursive calls grow into a tree.
        </p>
      )}

      {/* Call-stack rail: plates push on top and pop off, in step with the tree */}
      {showRail && open.length > 0 && (
        <div className="absolute bottom-3 left-3 z-10 flex flex-col" style={{ top: top - 4, width: RAIL_W - 12 }} aria-label="Call stack">
          <div className="mb-1.5 flex items-baseline justify-between px-0.5 text-[10.5px] uppercase tracking-wider text-ink-dim">
            <span>Call stack</span>
            <span className="normal-case tracking-normal">top ↓</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden">
            <AnimatePresence initial={false}>
              {[...open].reverse().map((node, i) => {
                const status = statuses[node.id];
                return (
                  <motion.div
                    key={node.id}
                    layout={!reduce.current}
                    initial={{ opacity: 0, y: -14, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, x: -24, transition: { duration: 0.22 } }}
                    transition={SPRING}
                    className={cn(
                      'shrink-0 rounded-lg border px-2 py-1 font-mono text-[11px] leading-[16px]',
                      i === 0 && status === 'returning' ? 'border-ok/70 bg-ok/10'
                        : i === 0 ? 'border-gold/70 bg-gold/10' : 'border-line-strong bg-surface',
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className={cn('truncate font-semibold', i === 0 ? 'text-gold-soft' : 'text-syn-fn')}>
                        {node.fn}
                        {compact && <span className="font-normal text-ink-muted">({node.args.join(', ')})</span>}
                      </span>
                      {i === 0 && status === 'returning' && rets[node.id] !== undefined
                        ? <span className="shrink-0 text-ok">↩ {rets[node.id]}</span>
                        : <span className="shrink-0 text-[9.5px] text-ink-dim">#{node.order}</span>}
                    </div>
                    {!compact && node.params.length > 0 && (
                      <div className="truncate text-ink-muted">
                        {node.params.map((name, k) => `${name}=${node.args[k]}`).join(' ')}
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </div>
      )}

      {/* The tree lives right of the call-stack rail and is clipped there, so a wide tree never slides under it. */}
      <div className="absolute inset-y-0 right-0 overflow-hidden" style={{ left: railW }}>
      <motion.div
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: worldW, height: worldH }}
        initial={false}
        animate={camera}
        transition={drag.current ? { duration: 0 } : SPRING}
      >
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={worldW} height={worldH} aria-hidden>
          {tree.nodes.map((node, i) => {
            if (node.parent === null || statuses[i] === 'hidden') return null;
            const parent = tree.nodes[node.parent];
            const status = statuses[i];
            const onChain = status === 'active' || status === 'waiting' || status === 'returning';
            const color = status === 'returning' ? COLORS.ok : onChain ? COLORS.gold : status === 'done' ? `${COLORS.ok}88` : COLORS.line;
            return (
              <motion.path
                key={`e-${node.id}`}
                d={edgePath(parent, node)}
                fill="none"
                stroke={color}
                strokeWidth={onChain ? 2.2 : 1.6}
                strokeLinecap="round"
                initial={previous && previous[i] === 'hidden' ? { pathLength: 0 } : false}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.35 / speed, ease: [0.22, 1, 0.36, 1] }}
                style={{ transition: 'stroke 300ms, stroke-width 300ms' }}
              />
            );
          })}
        </svg>

        <AnimatePresence>
          {tree.nodes.map((node, i) => (statuses[i] === 'hidden' ? null : (
            <CallBox
              key={node.id}
              node={node}
              status={statuses[i]}
              ret={rets[i]}
              fresh={Boolean(previous && previous[i] === 'hidden')}
            />
          )))}
        </AnimatePresence>

        {/* The returned value travels up the edge into the caller */}
        <AnimatePresence>
          {tree.nodes.map((node, i) => {
            if (statuses[i] !== 'returning' || node.parent === null || rets[i] === undefined || reduce.current) return null;
            const parent = tree.nodes[node.parent];
            return (
              <motion.span
                key={`ret-${node.id}-${at}`}
                className="absolute left-0 top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-full border border-ok bg-ok px-2 font-mono text-[11.5px] font-bold leading-[20px] text-obsidian shadow-[0_6px_16px_-6px_rgba(94,194,143,0.8)]"
                initial={{ x: node.x + PAD.left, y: node.y + PAD.top - 6, opacity: 0, scale: 0.6 }}
                animate={{
                  x: [node.x + PAD.left, node.x + PAD.left, parent.x + PAD.left],
                  y: [node.y + PAD.top - 6, node.y + PAD.top - 14, parent.y + CALL_H + PAD.top - 4],
                  opacity: [0, 1, 0],
                  scale: [0.6, 1.1, 0.9],
                }}
                exit={{ opacity: 0 }}
                transition={{ duration: flightMs / 1000, times: [0, 0.3, 1], ease: 'easeInOut' }}
              >
                ↑ {rets[i]}
              </motion.span>
            );
          })}
        </AnimatePresence>
      </motion.div>
      </div>

      {!compact && (
        <div className={cn(glass, 'absolute bottom-3 z-20 hidden items-center gap-3 px-2.5 py-1 text-[11px] text-ink-muted sm:flex')} style={{ left: railW + 12 }}>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border-2 border-gold bg-gold/20" />running</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border-2 border-point/60" />waiting</span>
          <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm border-2 border-ok/60" />returned</span>
        </div>
      )}

      <div className={cn(glass, 'absolute bottom-3 right-3 z-20 flex items-center overflow-hidden')} role="group" aria-label="Zoom recursion tree">
        <button type="button" className="grid h-7 w-7 place-items-center text-ink-muted hover:bg-surface-hover hover:text-ink" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}><Minus className="h-3.5 w-3.5" /></button>
        <span className="w-11 text-center font-mono text-[11px] tabular-nums text-ink-muted">{Math.round(camera.scale * 100)}%</span>
        <button type="button" className="grid h-7 w-7 place-items-center text-ink-muted hover:bg-surface-hover hover:text-ink" aria-label="Zoom in" onClick={() => zoomBy(1.2)}><Plus className="h-3.5 w-3.5" /></button>
        <span className="h-4 w-px bg-line" />
        <button type="button" className={cn('grid h-7 w-7 place-items-center hover:bg-surface-hover', manual ? 'text-gold' : 'text-ink-muted')} aria-label="Fit to view" title="Fit to view (auto-follow)" onClick={() => setManual(null)}><Maximize className="h-3.5 w-3.5" /></button>
      </div>
    </div>
  );
}
