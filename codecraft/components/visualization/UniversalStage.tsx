'use client';
import {
  AnimatePresence, animate, motion, motionValue, useMotionValue, useTransform,
  type AnimationPlaybackControls, type MotionValue,
} from 'framer-motion';
import { Maximize, Minus, Plus, TriangleAlert } from 'lucide-react';
import { UninitChip } from '@/components/visualization/UninitChip';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { FrameNode, TraceFrame } from '@/lib/trace';
import type { ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';
import {
  CELLS_INDEX, CELLS_LABEL, CELL_H, MATRIX_CELL, MATRIX_HEAD, STACK_CELL_H, STACK_CELL_W, STACK_LABEL, STRUCT_HEADER,
  LANE_GAP, STRUCT_ROW, TREE_W, edgeRole, foldStart, stackRows, isDeadCell, isFolded, matrixOf, morph, nullStub, pathOf, routeTo, selfLoop, socketOf, structRows, type Rect, type Route,
} from '@/src/renderer/geometry';
import { BADGE_H, holderMap, layoutBadges } from '@/src/renderer/badges';
import { rewires } from '@/src/renderer/rewire';
import { ARRAY_KINDS, type Box, type Scene, type StructureKind } from '@/src/renderer/scene';
import { roleColor } from '@/src/utils/listModel';
import { glass, ViewToggle } from './ViewToggle';

const SPRING = { type: 'spring', stiffness: 300, damping: 28 } as const;
const PAD = { top: 84, left: 36, right: 36, bottom: 64 };
/** Room kept between the highest over-the-row arc and the top of the fitted view (clears the step banner). */
const ARC_MARGIN = 40;

const KIND_LABEL: Record<StructureKind, string> = {
  array: 'array',
  stack: 'stack · LIFO',
  queue: 'queue · FIFO',
  matrix: '2D array · adjacency matrix',
  struct: 'struct',
  list: 'singly linked list',
  dlist: 'doubly linked list',
  tree: 'binary tree · Reingold–Tilford',
  forest: 'array of trees',
  buckets: 'array of lists',
  graph: 'graph · force-directed',
};

type XY = { x: MotionValue<number>; y: MotionValue<number> };
const DONE = motionValue(1);
const NO_CELLS: ReadonlySet<string> = new Set();
/** Light-yellow wash for whatever is being pointed at (a node, or one cell). */
const POINTED_BG = 'bg-stage-pointed';
const POINTED_RING = 'border-point shadow-[0_0_0_4px_rgba(253,230,138,0.3)]';

const shortAddr = (value: string) => (value.startsWith('0x') && value.length > 7 ? `0x…${value.slice(-4)}` : value);

function Value({ value, pointer }: { value: string; pointer: boolean }) {
  if (value === '?') return <UninitChip />;
  if (value === 'NULL') return <span className="text-ink-muted"><span aria-hidden className="mr-0.5">⏚</span>NULL</span>;
  if (pointer && value.startsWith('0x')) return <span className="text-stage-wire">{shortAddr(value)}</span>;
  return <span className="text-ink">{value}</span>;
}

/** An index variable pointing at a cell: a small coloured pill, e.g. "▲ j". */
function CursorPin({ name, direction = 'up' }: { name: string; direction?: 'up' | 'left' }) {
  const color = roleColor(name);
  return (
    <span
      className="inline-flex items-center gap-0.5 rounded-full border bg-stage-board px-1.5 font-mono text-[11.5px] font-medium leading-[15px]"
      style={{ color, borderColor: color }}
    >
      <span aria-hidden className="text-[9px]">{direction === 'up' ? '▲' : '◀'}</span>{name}
    </span>
  );
}

/* ---------------------------------------------------------------- stack (LIFO, drawn upright) */

const CELL_SPRING = { type: 'spring', stiffness: 420, damping: 30 } as const;

/**
 * An array stack: [0] sits on the floor, live cells (0..top) are solid, slots above `top` are
 * dashed and show the stale value still in memory. Pushed cells drop in from above, popped cells
 * lift off, and the `top` pin slides to its new row. Cells the trace never reaches are one `+N`
 * chip on top (`box.fold`), which unfolds on click.
 */
function StackBody({ node, box, changed, pointedCells, label, onToggleFold }: { node: FrameNode; box: Box; changed: Set<string>; pointedCells: ReadonlySet<string>; label: string; onToggleFold?: (id: string) => void }) {
  const n = node.fields.length;
  const fold = box.fold;
  const rows = stackRows(node, fold);
  const shown = fold === undefined ? node.fields : node.fields.slice(0, fold);
  const top = box.top ?? n - 1;
  const rowY = (i: number) => (rows - 1 - i) * STACK_CELL_H;
  const pinY = top >= 0 ? rowY(Math.min(top, rows - 1)) + STACK_CELL_H / 2 : rows * STACK_CELL_H + 4;
  const action = box.action;
  // `top = top + 1` runs before the value is stored, so a fresh push names no value yet.
  const caption = !action ? null
    : action.verb === 'pop' ? `pop ${node.fields[action.at]?.value ?? ''}`
      : action.fresh ? 'push' : `push ${node.fields[action.at]?.value ?? ''}`;
  const state = top < 0 ? 'empty' : top >= n - 1 ? 'full' : `${top + 1} of ${n}`;
  return (
    <>
      <div className="flex items-baseline gap-2 text-[11px]" style={{ height: STACK_LABEL, width: box.w }}>
        <span className="truncate text-ink-muted">{label}</span>
        <span className={cn('shrink-0 text-[11px]', top < 0 || top >= n - 1 ? 'text-warn' : 'text-ink-dim')}>{state}</span>
        {box.refold && onToggleFold && (
          <button
            type="button"
            className="shrink-0 rounded-full border border-stage-line px-1.5 text-[11px] leading-[14px] text-ink-muted hover:border-stage-edge hover:text-ink"
            onClick={() => onToggleFold(node.id)}
            aria-label={`Fold the unused cells of ${label}`}
          >
            fold
          </button>
        )}
      </div>
      {/* The container is open at the top, like a real stack of plates. */}
      <div className="relative rounded-b-xl border-x-2 border-b-[3px] border-stage-edge" style={{ width: STACK_CELL_W, height: rows * STACK_CELL_H }}>
        {fold !== undefined && (
          <button
            type="button"
            data-fold={node.id}
            className="absolute inset-x-1.5 grid place-items-center rounded-md border border-dashed border-stage-line bg-stage-board/60 text-[12px] text-ink-dim transition-colors hover:text-ink"
            style={{ top: rowY(fold) + 3, height: STACK_CELL_H - 6 }}
            onClick={() => onToggleFold?.(node.id)}
            disabled={!onToggleFold}
            title={`Cells ${fold}–${n - 1} are never used in this run. Click to show them.`}
            aria-label={`Show ${n - fold} unused cells of ${label}`}
          >
            +{n - fold}
          </button>
        )}
        {shown.map((field, i) => (
          <div
            key={`slot-${field.name}`}
            className="absolute inset-x-1.5 flex items-center justify-between rounded-md border border-dashed border-stage-line px-2 text-[11px]"
            style={{ top: rowY(i) + 3, height: STACK_CELL_H - 6 }}
          >
            <span className="text-ink-dim">{i}</span>
            {i > top && <span className="italic text-ink-dim" title="Still in memory, but no longer on the stack">{field.value}</span>}
          </div>
        ))}
        <AnimatePresence initial={false}>
          {shown.map((field, i) => (i > top ? null : (
            <motion.div
              key={`cell-${field.name}`}
              className={cn(
                'absolute inset-x-1.5 flex items-center justify-between rounded-md border bg-stage-raised px-2 text-[14px] shadow-[0_6px_14px_-10px_rgba(0,0,0,0.9)]',
                // The top cell is what `top` points at: light yellow, like any pointed-at cell.
                i === top || pointedCells.has(field.name) ? `border-point ${POINTED_BG}` : 'border-stage-edge',
                changed.has(field.name) && 'bg-stage-changed',
              )}
              style={{ top: rowY(i) + 3, height: STACK_CELL_H - 6 }}
              initial={{ y: -STACK_CELL_H * 1.6 }}
              animate={{ y: 0, scale: 1 }}
              exit={{ y: -STACK_CELL_H * 1.6, scale: 0, transition: { duration: 0.32, ease: [0.4, 0, 1, 1] } }}
              transition={CELL_SPRING}
            >
              <span className="text-[11.5px] text-ink-muted">{i}</span>
              <Value value={field.value} pointer={field.pointer} />
            </motion.div>
          )))}
        </AnimatePresence>
        <motion.div
          className="absolute flex flex-col items-start gap-1"
          style={{ left: STACK_CELL_W + 6 }}
          initial={false}
          animate={{ top: pinY - 8 }}
          transition={CELL_SPRING}
        >
          <CursorPin name={top < 0 ? 'top -1' : 'top'} direction="left" />
          {caption && (
            // Re-keyed per caption so each new push/pop slides in; no exit (it is replaced in place).
            <motion.span
              key={caption}
              className={cn(
                'whitespace-nowrap rounded-full px-1.5 text-[11.5px] font-semibold leading-[16px]',
                action?.verb === 'push' ? 'bg-ok/25 text-ok' : 'bg-danger/25 text-danger',
              )}
              initial={{ x: -4 }}
              animate={{ x: 0 }}
              transition={{ duration: 0.2 }}
            >
              {caption}
            </motion.span>
          )}
        </motion.div>
      </div>
      <div className="mt-1 text-center text-[11px] uppercase tracking-wider text-ink-muted" style={{ width: STACK_CELL_W }}>bottom</div>
    </>
  );
}

/* ---------------------------------------------------------------- 2D array / adjacency matrix */

function MatrixBody({ node, before, label }: { node: FrameNode; before?: FrameNode; label: string }) {
  const rows = matrixOf(node);
  const old = before ? matrixOf(before) : null;
  const cols = Math.max(1, ...rows.map((row) => row.length));
  return (
    <>
      <div className="truncate text-[11px] text-ink-muted" style={{ height: CELLS_LABEL }}>{label}</div>
      <div className="grid" style={{ gridTemplateColumns: `${MATRIX_HEAD}px repeat(${cols}, ${MATRIX_CELL}px)`, gridAutoRows: `${MATRIX_CELL}px` }}>
        <span style={{ height: MATRIX_HEAD }} />
        {Array.from({ length: cols }, (_, c) => (
          <span key={`c${c}`} className="grid place-items-center text-[11px] text-ink-muted" style={{ height: MATRIX_HEAD }}>{c}</span>
        ))}
        {rows.map((row, r) => [
          <span key={`r${r}`} className="grid place-items-center pr-1 text-[11px] text-ink-muted">{r}</span>,
          ...row.map((value, c) => {
            const on = value !== '0' && value !== '?';
            const flipped = old && old[r]?.[c] !== undefined && old[r][c] !== value;
            return (
              <span
                key={`${r}-${c}`}
                className={cn(
                  'grid place-items-center border-b border-r border-stage-line text-[13px] transition-colors duration-500',
                  r === 0 && 'border-t', c === 0 && 'border-l',
                  on ? 'bg-stage-on font-semibold text-ink' : 'bg-stage-card text-ink-dim',
                  flipped && 'bg-stage-changed text-ink',
                )}
                title={`[${r}][${c}] = ${value}`}
              >
                {value}
              </span>
            );
          }),
        ])}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- array cells (array / queue) */

const PIN_ROW = 16;

/** Which cells hold queued values: front..rear, wrapping around for circular queues. */
function queueLive(cursors: { name: string; index: number }[]): ((i: number) => boolean) | null {
  const front = cursors.find((cursor) => cursor.name === 'front')?.index;
  const rear = cursors.find((cursor) => cursor.name === 'rear')?.index;
  if (front === undefined || rear === undefined) return null;
  if (front < 0 || rear < 0 || front === rear + 1) return () => false;
  if (front <= rear) return (i) => i >= front && i <= rear;
  return (i) => i >= front || i <= rear;
}

type CellsProps = {
  node: FrameNode;
  before?: FrameNode;
  box: Box;
  ring: string;
  changed: Set<string>;
  cursors: { name: string; index: number }[];
  prevCursors: { name: string; index: number }[];
  cellPointed: (name: string, i: number) => boolean;
  label: string;
  stepKey: number;
  /** The learner unfolded this array's unused cells. */
  expanded: boolean;
  onToggleFold?: (id: string) => void;
};

/**
 * A row of cells. Cells past the owner's count (`mh->size`) get a dark cell and grey text; a long trailing run of
 * unused cells is one `+N` chip that unfolds on click. Index cursors are pins that slide between cells; a new value rolls into its
 * cell, and a value copied from another cell of the same array (arr[j] = arr[j + 1]) flies over.
 * Queues do the same for cells outside front..rear and caption each enqueue / dequeue.
 */
function CellsBody({ node, before, box, ring, changed, cursors, prevCursors, cellPointed, label, stepKey, expanded, onToggleFold }: CellsProps) {
  const n = node.fields.length;
  const fold = box.fold;
  const shown = fold === undefined ? node.fields : node.fields.slice(0, fold);
  const slotOf = (index: number) => (fold === undefined ? index : Math.min(index, fold));
  const refoldable = expanded && foldStart(node, Math.max(-1, ...cursors.filter((cursor) => cursor.index < n).map((cursor) => cursor.index))) !== undefined;
  const stale = typeof node.used === 'number' ? ` (past ${label}'s count, ${node.used})` : '';
  const live = box.kind === 'queue' ? queueLive(cursors) : null;
  const rank = new Map<string, number>();
  const used = new Map<number, number>();
  cursors.forEach((cursor) => {
    const k = used.get(cursor.index) ?? 0;
    used.set(cursor.index, k + 1);
    rank.set(cursor.name, k);
  });

  // Copies inside the array: the new value was sitting in another cell one step earlier.
  const flights: { from: number; to: number; value: string }[] = [];
  if (before && before.fields.length === n) {
    node.fields.forEach((field, i) => {
      if (!changed.has(field.name) || before.fields[i].value === field.value) return;
      let best = -1;
      before.fields.forEach((old, j) => {
        if (j !== i && old.value === field.value && (best < 0 || Math.abs(j - i) < Math.abs(best - i))) best = j;
      });
      if (best >= 0 && (fold === undefined || (best < fold && i < fold))) flights.push({ from: best, to: i, value: field.value });
    });
  }

  // Queue captions: rear moved = enqueue, front moved = dequeue.
  let caption: { text: string; tone: 'ok' | 'danger' } | null = null;
  if (box.kind === 'queue') {
    const was = (name: string) => prevCursors.find((cursor) => cursor.name === name)?.index;
    const now = (name: string) => cursors.find((cursor) => cursor.name === name)?.index;
    const rearNow = now('rear');
    const rearBefore = was('rear');
    const frontNow = now('front');
    const frontBefore = was('front');
    if (rearNow !== undefined && rearBefore !== undefined && rearNow !== rearBefore && rearNow >= 0) {
      caption = { text: `enqueue ${node.fields[rearNow]?.value ?? ''}`.trim(), tone: 'ok' };
    } else if (frontBefore !== undefined && frontNow !== undefined && frontNow !== frontBefore && frontBefore >= 0) {
      caption = { text: `dequeue ${node.fields[frontBefore]?.value ?? ''}`.trim(), tone: 'danger' };
    }
  }

  return (
    <>
      <div className="flex items-baseline gap-2 text-[11px] text-ink-muted" style={{ height: CELLS_LABEL }}>
        <span className="truncate">{label}</span>
        {refoldable && onToggleFold && (
          <button
            type="button"
            className="shrink-0 rounded-full border border-stage-line px-1.5 text-[11px] leading-[14px] text-ink-muted hover:border-stage-edge hover:text-ink"
            onClick={() => onToggleFold(node.id)}
            aria-label={`Fold the unused cells of ${label}`}
          >
            fold
          </button>
        )}
        {caption && (
          <motion.span
            key={`${caption.text}-${stepKey}`}
            className={cn('shrink-0 rounded-full px-1.5 text-[11.5px] font-semibold leading-[15px]', caption.tone === 'ok' ? 'bg-ok/25 text-ok' : 'bg-danger/25 text-danger')}
            initial={{ y: 4 }}
            animate={{ y: 0 }}
            transition={{ duration: 0.2 }}
          >
            {caption.text}
          </motion.span>
        )}
      </div>
      <div className={cn('relative flex rounded-lg border bg-stage-card', ring)} style={{ height: CELL_H }}>
        {shown.map((field, i) => {
          const outside = live !== null && !live(i);
          const dead = outside || isDeadCell(node, i);
          return (
            <div
              key={field.name}
              className={cn(
                'relative shrink-0 overflow-hidden border-r border-stage-line text-[14px] first:rounded-l-[7px] last:rounded-r-[7px] last:border-r-0 transition-colors duration-500',
                cellPointed(field.name, i) && !dead && `${POINTED_BG} shadow-[inset_0_0_0_2px_rgba(253,230,138,0.85)]`,
                changed.has(field.name) && 'bg-stage-changed',
                changed.has(field.name) && before?.fields[i]?.value === '?' && field.value !== '?' && 'animate-init',
                dead && 'bg-stage-board',
              )}
              style={{ width: box.cellW }}
              title={outside ? `[${i}] = ${field.value} (not in the queue)` : dead ? `[${i}] = ${field.value}${stale}` : `[${i}] = ${field.value}`}
            >
              <AnimatePresence initial={false}>
                <motion.span
                  key={field.value}
                  className="absolute inset-0 grid place-items-center"
                  initial={{ y: -CELL_H }}
                  animate={{ y: 0 }}
                  exit={{ y: CELL_H, transition: { duration: 0.18 } }}
                  transition={CELL_SPRING}
                >
                  {dead && field.value !== '?'
                    ? <span className="text-ink-dim">{field.pointer ? shortAddr(field.value) : field.value}</span>
                    : <Value value={field.value} pointer={field.pointer} />}
                </motion.span>
              </AnimatePresence>
              {field.pointer && field.value !== 'NULL' && field.value !== '?' && (
                <span className={cn('absolute bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full border-2 border-stage-board', dead ? 'bg-ink-dim' : 'bg-stage-wire')} />
              )}
            </div>
          );
        })}
        {fold !== undefined && (
          <button
            type="button"
            data-fold={node.id}
            className="relative grid shrink-0 place-items-center rounded-r-[7px] border-l border-dashed border-stage-line bg-stage-board/60 text-[12px] text-ink-dim transition-colors hover:text-ink"
            style={{ width: box.cellW }}
            onClick={() => onToggleFold?.(node.id)}
            disabled={!onToggleFold}
            title={`Cells ${fold}–${n - 1} are not in use${stale}. Click to show them.`}
            aria-label={`Show ${n - fold} unused cells of ${label}`}
          >
            +{n - fold}
          </button>
        )}
        <AnimatePresence>
          {flights.map((flight) => (
            <motion.span
              key={`${stepKey}-${flight.from}-${flight.to}`}
              className="pointer-events-none absolute left-0 top-0 z-10 grid place-items-center rounded-md border border-gold bg-stage-changed text-[14px] font-semibold text-ink shadow-[0_8px_18px_-8px_rgba(245,158,11,0.9)]"
              style={{ width: box.cellW - 8, height: CELL_H - 10, marginTop: 5, marginLeft: 4 }}
              initial={{ x: flight.from * box.cellW, y: 0, opacity: 1 }}
              animate={{
                x: [flight.from * box.cellW, ((flight.from + flight.to) / 2) * box.cellW, flight.to * box.cellW],
                y: [0, -CELL_H * 0.9, 0],
                opacity: [1, 1, 0],
              }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6, times: [0, 0.5, 1], ease: 'easeInOut', opacity: { duration: 0.6, times: [0, 0.97, 1] } }}
            >
              {flight.value}
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
      <div className="relative" style={{ height: CELLS_INDEX }}>
        <div className="flex">
          {shown.map((field, i) => (
            <div key={field.name} className="shrink-0 text-center text-[11px] leading-[14px] text-ink-muted" style={{ width: box.cellW }}>{i}</div>
          ))}
          {fold !== undefined && (
            <div className="shrink-0 text-center text-[11px] leading-[14px] text-ink-muted" style={{ width: box.cellW }}>{fold === n - 1 ? fold : `${fold}–${n - 1}`}</div>
          )}
        </div>
        {cursors.map((cursor) => (
          <motion.div
            key={cursor.name}
            className="absolute left-0 top-[14px]"
            initial={false}
            animate={{ x: (slotOf(cursor.index) + 0.5) * box.cellW, y: (rank.get(cursor.name) ?? 0) * PIN_ROW }}
            transition={CELL_SPRING}
          >
            <div className="-translate-x-1/2">
              <CursorPin name={cursor.index < 0 || cursor.index >= n ? `${cursor.name} ${cursor.index}` : cursor.name} />
            </div>
          </motion.div>
        ))}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- tree node (circle) */

function TreeBody({ node, changed, ring, pointed }: { node: FrameNode; changed: Set<string>; ring: string; pointed: boolean }) {
  const scalars = node.fields.filter((field) => !field.pointer);
  const key = scalars[0];
  const extras = scalars.slice(1, 3);
  const r = TREE_W / 2;
  return (
    <div
      className={cn(
        'relative grid h-full w-full place-items-center rounded-full border-2 shadow-[0_10px_24px_-14px_rgba(0,0,0,0.95)] transition-[border-color,box-shadow,background-color] duration-300',
        pointed ? POINTED_BG : 'bg-stage-raised',
        ring,
        node.freed && 'border-dashed border-danger',
      )}
      title={`${node.type} at ${node.id}`}
    >
      <span className={cn('text-[16px] font-semibold leading-none', changed.has(key?.name ?? '') ? 'text-gold' : 'text-ink')}>{key?.value ?? '·'}</span>
      {extras.length > 0 && (
        <span className="absolute -right-3 -top-2 flex gap-0.5">
          {extras.map((field) => (
            <span
              key={field.name}
              className={cn('rounded-full border bg-stage-board px-1 text-[10.5px] leading-[14px]', changed.has(field.name) ? 'border-gold/60 text-gold' : 'border-stage-edge text-ink-muted')}
              title={`${field.name} = ${field.value}`}
            >
              {field.name.length <= 3 ? field.name : field.name[0]}{field.value}
            </span>
          ))}
        </span>
      )}
      <span className="absolute -bottom-[15px] whitespace-nowrap text-[10.5px] text-ink-muted">{shortAddr(node.id)}</span>
      {node.fields.filter((field) => field.pointer).slice(0, 2).map((field) => {
        const { at } = socketOf(node, 'tree', field.name);
        const side = at.x < r ? 'left' : 'right';
        const stub = field.value === 'NULL' ? nullStub(at, side) : null;
        return (
          <span key={field.name}>
            {stub && (
              // NULL child: a short dashed stub and ground bar, quiet but visible.
              <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width={1} height={1} aria-hidden>
                <line x1={stub.from.x} y1={stub.from.y} x2={stub.to.x} y2={stub.to.y} className="stroke-ink-muted" strokeWidth={1.4} strokeDasharray="3 2.5" strokeLinecap="round" />
                <line x1={stub.bar[0].x} y1={stub.bar[0].y} x2={stub.bar[1].x} y2={stub.bar[1].y} className="stroke-ink-muted" strokeWidth={1.6} strokeLinecap="round" />
              </svg>
            )}
            {(field.name === 'left' || field.name === 'right') && (
              // L/R tick: the side is readable without relying on colour.
              <span
                aria-hidden
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-[9px] font-semibold leading-none text-ink-muted"
                style={{ left: at.x + (side === 'left' ? -9 : 9), top: at.y - 9 }}
              >
                {side === 'left' ? 'L' : 'R'}
              </span>
            )}
            <span
              className={cn('absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-stage-board', field.value === 'NULL' ? 'bg-ink-muted' : 'bg-stage-wire')}
              style={{ left: at.x, top: at.y }}
              title={`${field.name} = ${field.value}`}
            />
          </span>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------------- nodes */

type NodeProps = {
  node: FrameNode;
  /** The same block one step earlier (cell-level change highlights). */
  before?: FrameNode;
  box: Box;
  pos: XY;
  changed: Set<string>;
  cursors: { name: string; index: number }[];
  hot: boolean;
  alert: boolean;
  /** A pointer variable holds this block's address. */
  pointed: boolean;
  /** Cells a pointer variable points into (`int *p = &a[2]`), by field name. */
  pointedCells: ReadonlySet<string>;
  label?: string;
  /** Cursors on this block one step earlier (queue enqueue/dequeue captions). */
  prevCursors: { name: string; index: number }[];
  /** Changes every step, so one-shot effects (a value flying between cells) replay. */
  stepKey: number;
  expanded: boolean;
  onToggleFold?: (id: string) => void;
};

function NodeView({ node, before, box, pos, changed, cursors, hot, alert, pointed, pointedCells, label, prevCursors, stepKey, expanded, onToggleFold }: NodeProps) {
  const ring = alert
    ? 'border-danger shadow-[0_0_0_4px_rgba(240,97,109,0.4)]'
    : hot ? 'border-gold shadow-[0_0_0_4px_rgba(245,158,11,0.4)]'
      : pointed ? POINTED_RING : 'border-stage-edge';
  const cellPointed = (name: string, i: number) => pointedCells.has(name) || cursors.some((cursor) => cursor.index === i);
  const common = {
    className: 'absolute left-0 top-0 font-mono',
    style: { x: pos.x, y: pos.y, width: box.w, height: box.h },
    // Nothing on the stage fades: blocks pop in, shrink away, and stay fully opaque in between.
    initial: { scale: 0.85 },
    animate: { scale: 1 },
    exit: { scale: 0, transition: { duration: 0.35 } },
    transition: SPRING,
  };

  if (box.style === 'cells') {
    return (
      <motion.div {...common}>
        <CellsBody
          node={node}
          before={before}
          box={box}
          ring={ring}
          changed={changed}
          cursors={cursors}
          prevCursors={prevCursors}
          cellPointed={cellPointed}
          label={label ?? node.label ?? shortAddr(node.id)}
          stepKey={stepKey}
          expanded={expanded}
          onToggleFold={onToggleFold}
        />
      </motion.div>
    );
  }

  if (box.style === 'tree') {
    return (
      <motion.div {...common}>
        <TreeBody node={node} changed={changed} ring={ring} pointed={pointed} />
      </motion.div>
    );
  }

  if (box.style === 'stack') {
    return (
      <motion.div {...common}>
        <StackBody node={node} box={box} changed={changed} pointedCells={pointedCells} label={label ?? node.label ?? shortAddr(node.id)} onToggleFold={onToggleFold} />
      </motion.div>
    );
  }

  if (box.style === 'matrix') {
    return (
      <motion.div {...common}>
        <MatrixBody node={node} before={before} label={label ?? node.label ?? shortAddr(node.id)} />
      </motion.div>
    );
  }

  const { shown, hidden } = structRows(node);
  return (
    <motion.div {...common}>
      <div className={cn('h-full overflow-hidden rounded-xl border shadow-[0_14px_30px_-18px_rgba(0,0,0,0.95)] transition-[border-color,box-shadow,background-color] duration-300', pointed && !node.freed ? POINTED_BG : 'bg-stage-card', ring, node.freed && 'border-dashed border-danger')}>
        <div className="flex items-center justify-between border-b border-stage-line px-2.5 text-[11.5px]" style={{ height: STRUCT_HEADER }}>
          <span className="truncate text-ink-muted">{node.label ? `${node.label} · ` : ''}{node.type}</span>
          <span className={node.freed ? 'text-danger' : 'text-stage-wire'}>{node.freed ? 'freed' : shortAddr(node.id)}</span>
        </div>
        {shown.map((field) => {
          // Back-pointers (`prev`) have their socket on the left edge, matching socketOf.
          const back = field.pointer && edgeRole(field.name) === 'back';
          const firstWrite = field.value !== '?' && before?.fields.find((item) => item.name === field.name)?.value === '?';
          return (
            <div
              key={firstWrite ? `${field.name}:init` : field.name}
              className={cn('relative flex items-center justify-between gap-2 text-[12px] transition-colors duration-500', back ? 'pl-5 pr-2.5' : 'pl-2.5 pr-5', pointedCells.has(field.name) && POINTED_BG, changed.has(field.name) && 'bg-stage-changed', firstWrite && 'animate-init')}
              style={{ height: STRUCT_ROW }}
            >
              <span className="truncate text-ink-dim">{field.name}</span>
              <span className="truncate"><Value value={field.value} pointer={field.pointer} /></span>
              {field.pointer && (
                <span className={cn('absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full border-2 border-stage-board', back ? 'left-[6px]' : 'right-[6px]', field.value === 'NULL' || field.value === '?' ? 'bg-ink-muted' : 'bg-stage-wire')} />
              )}
            </div>
          );
        })}
        {hidden > 0 && (
          <div className="px-2.5 text-[11px] text-ink-muted" style={{ height: STRUCT_ROW }}>+{hidden} more fields</div>
        )}
      </div>
    </motion.div>
  );
}

/* ---------------------------------------------------------------- wires */

type WireProps = {
  id: string;
  from: XY;
  fromNode: FrameNode;
  fromBox: Box;
  field: string;
  to: XY;
  toBox: Box;
  oldTo?: XY;
  oldBox?: Box;
  progress?: MotionValue<number>;
  dangling: boolean;
  markerId: string;
  /** Under-the-row arcs only: how many lanes deeper than the default dip (Scene.lanes). */
  lane: number;
  /** From a cell past its owner's count: a stale pointer, drawn grey and dotted. */
  stale?: boolean;
};

/** Light blue at rest, gold while it changes, violet for back-pointers, grey for old or stale ones. */
const WIRE = { rest: '#7dd3fc', gold: '#f59e0b', goldSoft: '#fbbf24', back: '#c4b5fd', old: '#aab6c9', danger: '#ff6b78' } as const;

function Wire({ id, from, fromNode, fromBox, field, to, toBox, oldTo, oldBox, progress, dangling, markerId, lane, stale }: WireProps) {
  const socket = socketOf(fromNode, fromBox.style, field, fromBox.cellW, fromBox.fold);
  const self = fromBox.id === toBox.id;
  const t = progress ?? DONE;
  const before = oldTo ?? to;
  const d = useTransform([from.x, from.y, to.x, to.y, before.x, before.y, t], ([fx, fy, tx, ty, ox, oy, p]: number[]) => {
    const s = { x: fx + socket.at.x, y: fy + socket.at.y };
    const target: Rect = { x: tx, y: ty, w: toBox.w, h: toBox.h };
    const next: Route = self ? selfLoop(s, target) : routeTo(s, socket.dir, target, lane);
    if (!oldTo || !oldBox || p >= 1) return pathOf(s, next);
    const prior = routeTo(s, socket.dir, { x: ox, y: oy, w: oldBox.w, h: oldBox.h }, lane);
    return pathOf(s, morph(prior, next, p));
  });
  const moving = Boolean(oldTo);
  // Back-pointers (`prev`, `parent`) are violet and thinner, so the forward chain reads first.
  const back = edgeRole(field) === 'back';
  const marker = dangling ? '-bad' : moving ? '-hot' : stale ? '-old' : back ? '-back' : '';
  const rest = stale ? WIRE.old : back ? WIRE.back : WIRE.rest;
  return (
    <g data-wire={id} data-stale={stale ? '' : undefined} data-role={back ? 'back' : 'link'} data-side={fromBox.style === 'tree' && (field === 'left' || field === 'right') ? field : undefined}>
      {moving && <motion.path d={d} fill="none" stroke={WIRE.gold} strokeWidth={9} strokeLinecap="round" opacity={0.2} style={{ filter: 'blur(3px)' }} />}
      <motion.path
        d={d}
        fill="none"
        stroke={dangling ? WIRE.danger : moving ? WIRE.goldSoft : rest}
        strokeWidth={moving ? 3 : back ? 1.7 : 2.2}
        strokeDasharray={dangling ? '6 5' : stale ? '2 5' : undefined}
        strokeLinecap="round"
        markerEnd={`url(#${markerId}${marker})`}
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
      />
    </g>
  );
}

/* ---------------------------------------------------------------- was -> now cues */

type GhostProps = { from: XY; fromNode: FrameNode; fromBox: Box; field: string; to: XY; toBox: Box; delay: number; markerId: string };

/** Where a rewired pointer used to go: a grey dashed arrow ending in a cross, for the whole step. */
function GhostWire({ from, fromNode, fromBox, field, to, toBox, delay, markerId }: GhostProps) {
  const socket = socketOf(fromNode, fromBox.style, field, fromBox.cellW, fromBox.fold);
  const d = useTransform([from.x, from.y, to.x, to.y], ([fx, fy, tx, ty]: number[]) => {
    const s = { x: fx + socket.at.x, y: fy + socket.at.y };
    return pathOf(s, routeTo(s, socket.dir, { x: tx, y: ty, w: toBox.w, h: toBox.h }));
  });
  return (
    <motion.path
      data-ghost={`${fromNode.id}|${field}`}
      d={d}
      fill="none"
      stroke={WIRE.old}
      strokeWidth={1.6}
      strokeDasharray="3 4"
      strokeLinecap="round"
      markerEnd={`url(#${markerId}-was)`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay, duration: 0 }}
    />
  );
}

/** "next: 20 → 40" under the block whose pointer this step rewired. */
function RewireChip({ pos, box, slot, text, delay }: { pos: XY; box: Box; slot: number; text: string; delay: number }) {
  const below = box.style === 'tree' ? 18 : 4;
  const x = useTransform(pos.x, (value) => value + slot * 4);
  const y = useTransform(pos.y, (value) => value + box.h + below + slot * 20);
  return (
    <motion.div
      data-rewire={text}
      className="pointer-events-none absolute left-0 top-0 whitespace-nowrap rounded-full border border-gold bg-stage-board px-1.5 font-mono text-[11.5px] leading-[16px] text-gold-soft"
      style={{ x, y }}
      initial={{ scale: 0 }}
      animate={{ scale: 1 }}
      exit={{ scale: 0, transition: { duration: 0.15 } }}
      transition={{ delay, duration: 0.25 }}
    >
      {text}
    </motion.div>
  );
}

/* ---------------------------------------------------------------- stage */

type Props = {
  frames: TraceFrame[];
  scenes: Scene[];
  /** 1-based playback index. */
  index: number;
  speed: number;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
  /** Non-blocking message shown when a selection yields zero executed frames. */
  emptyMessage?: string | null;
  /** Ask the mentor why this step's undefined behaviour (frame.ub_warning) is dangerous. */
  onExplainUb?: (warning: string) => void;
  /** Arrays the learner unfolded (their scenes were built with every cell). */
  expanded?: ReadonlySet<string>;
  onToggleFold?: (id: string) => void;
};

const EMPTY_FRAME: TraceFrame = {
  step: 0,
  line_number: 1,
  event: 'assign',
  call_stack: [],
  stack_vars: [],
  nodes: [],
  edges: [],
  cursors: [],
  stdout_delta: '',
};
const EMPTY_SCENE: Scene = { boxes: new Map(), structures: [], width: 0, height: 0 };

export function UniversalStage({ frames, scenes, index, speed, view, onViewChange, emptyMessage, expanded, onToggleFold, onExplainUb }: Props) {
  const hasFrames = frames.length > 0 && scenes.length > 0;
  const frame = hasFrames ? (frames[index - 1] ?? frames[0]) : EMPTY_FRAME;
  const scene = hasFrames ? (scenes[index - 1] ?? scenes[0]) : EMPTY_SCENE;
  const prevFrame = hasFrames ? frames[index - 2] : undefined;
  const prevNodes = useMemo(() => new Map((prevFrame?.nodes ?? []).map((node) => [node.id, node])), [prevFrame]);
  const reduce = useRef(false);
  useEffect(() => { reduce.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches; }, []);

  /* --- node positions: one spring-driven pair of motion values per address */
  const positions = useRef(new Map<string, XY>());
  const posOf = (id: string, box: Box): XY => {
    let entry = positions.current.get(id);
    if (!entry) {
      entry = { x: motionValue(box.x + PAD.left), y: motionValue(box.y + PAD.top) };
      positions.current.set(id, entry);
    }
    return entry;
  };
  scene.boxes.forEach((box, id) => posOf(id, box));
  const layoutKey = [...scene.boxes.values()].map((box) => `${box.id}:${box.x}:${box.y}`).join('|');
  useEffect(() => {
    const running: AnimationPlaybackControls[] = [];
    scene.boxes.forEach((box, id) => {
      const entry = positions.current.get(id)!;
      const x = box.x + PAD.left;
      const y = box.y + PAD.top;
      if (reduce.current) { entry.x.set(x); entry.y.set(y); return; }
      running.push(animate(entry.x, x, SPRING), animate(entry.y, y, SPRING));
    });
    return () => running.forEach((item) => item.stop());
    // layoutKey captures every position change of this scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  /* --- retargeted pointers morph from where they pointed on screen to where they point now.
         One step forward morphs from the step before; one step back morphs from the step just
         left (undoing it); a jump glides directly. */
  const progress = useMotionValue(1);
  const [retargeted, setRetargeted] = useState<Map<string, string>>(new Map());
  const shownBefore = useRef<number | null>(null);
  useEffect(() => {
    const last = shownBefore.current;
    shownBefore.current = index;
    const source = last !== null && Math.abs(index - last) === 1 ? frames[last - 1] : undefined;
    const changes = new Map<string, string>();
    if (source && !reduce.current) {
      const before = new Map(source.edges.map((edge) => [`${edge.from}|${edge.field}`, edge.to]));
      frame.edges.forEach((edge) => {
        const old = before.get(`${edge.from}|${edge.field}`);
        if (old && edge.to && old !== edge.to && scene.boxes.has(old)) changes.set(`${edge.from}|${edge.field}`, old);
      });
    }
    setRetargeted(changes);
    if (!changes.size) { progress.set(1); return undefined; }
    progress.set(0);
    const controls = animate(progress, 1, { duration: 0.55 / speed, ease: [0.65, 0, 0.35, 1] });
    return () => controls.stop();
    // `frames`/`index` pick the morph source; the rest restart it when the picture changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, scene, speed, progress]);

  /* --- what this step rewired (ghost of the old arrow + caption), independent of how we got here */
  const stepRewires = useMemo(() => rewires(prevFrame, frame), [prevFrame, frame]);
  const cueDelay = reduce.current ? 0 : 0.55 / speed;

  /* --- what changed since the previous step */
  const changed = useMemo(() => {
    const map = new Map<string, Set<string>>();
    if (!prevFrame) return map;
    const old = new Map(prevFrame.nodes.map((node) => [node.id, node]));
    frame.nodes.forEach((node) => {
      const before = old.get(node.id);
      if (!before) return;
      const set = new Set(node.fields.filter((field) => before.fields.find((item) => item.name === field.name)?.value !== field.value).map((field) => field.name));
      if (set.size) map.set(node.id, set);
    });
    return map;
  }, [frame, prevFrame]);
  const fresh = useMemo(() => new Set(frame.nodes.filter((node) => !prevFrame?.nodes.some((item) => item.id === node.id)).map((node) => node.id)), [frame, prevFrame]);

  /* --- role badges for pointer variables: lanes, recursion counts and NULL placement (badges.ts) */
  const owner = useMemo(() => holderMap(frame), [frame]);
  const badges = useMemo(() => {
    if (!hasFrames) return { spots: [], strip: [] };
    // Structure captions under each structure are kept clear of labels.
    const captions = scene.structures
      .filter((item) => item.ids.length > 1 || ARRAY_KINDS.has(item.kind))
      .map((item) => ({ x: item.x, y: item.y + item.h + 20, w: KIND_LABEL[item.kind].length * 6.6, h: 16 }));
    return layoutBadges(frames, Math.min(index, frames.length) - 1, scene, captions);
  }, [hasFrames, frames, index, scene]);

  /* --- heap arrays reached through a struct field read as `q->arr` instead of an address */
  const heapLabels = useMemo(() => {
    const labels = new Map<string, string>();
    frame.edges.forEach((edge) => {
      if (!edge.to || labels.has(edge.to)) return;
      const target = frame.nodes.find((item) => item.id === edge.to);
      if (!target || target.label || target.region !== 'heap' || !target.fields.every((field) => /^\[\d+\]$/.test(field.name))) return;
      const holder = frame.stack_vars.find((variable) => variable.value === edge.from)?.name
        ?? frame.nodes.find((item) => item.id === edge.from)?.label;
      if (holder) labels.set(edge.to, `${holder}->${edge.field}`);
    });
    frame.stack_vars.forEach((variable) => {
      const target = frame.nodes.find((item) => item.id === variable.value);
      if (target && !target.label && !labels.has(target.id) && target.fields.every((field) => /^\[\d+\]$/.test(field.name))) labels.set(target.id, variable.name);
    });
    return labels;
  }, [frame]);

  /* --- light-yellow targets: blocks a pointer variable holds, and cells it points into */
  const pointed = useMemo(() => {
    const whole = new Set<string>();
    const cells = new Map<string, Set<string>>();
    frame.stack_vars.forEach((variable) => {
      if (!/^0x[0-9a-f]+$/i.test(variable.value)) return;
      const node = owner.get(variable.value);
      if (!node) return;
      if (variable.value === node) { whole.add(node); return; }
      const field = frame.nodes.find((item) => item.id === node)?.fields.find((item) => item.address === variable.value);
      if (field) cells.set(node, (cells.get(node) ?? new Set<string>()).add(field.name));
    });
    return { whole, cells };
  }, [frame, owner]);

  /* --- tutor checkpoints */
  const tag = frame.checkpoint_tag ?? '';
  const alertNode = tag.startsWith('avl_imbalance:') ? tag.split(':')[1] : null;
  const crashed = tag.startsWith('crash:');
  const banner = alertNode
    ? `AVL imbalance at ${(() => {
      const key = frame.nodes.find((node) => node.id === alertNode)?.fields.find((field) => !field.pointer)?.value;
      return key ? `[${key}]` : alertNode;
    })()}: balance factor ${tag.split(':')[2]}. A rotation is needed.`
    : crashed ? `Crash: ${tag.slice(6)}` : null;

  /* --- camera: auto-fit until the learner pans or zooms */
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 800, height: 400 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Structure labels (10.5px mono, ~6.6px per character) can run past a narrow structure.
  const labelRight = Math.max(0, ...scene.structures.map((item) => item.x + KIND_LABEL[item.kind].length * 6.6));
  const worldW = Math.max(240, scene.width, labelRight) + PAD.left + PAD.right;
  // Arcs in deeper lanes dip further below the lowest row; keep them inside the fitted view.
  const laneDepth = Math.max(0, ...(scene.lanes?.values() ?? [])) * LANE_GAP;
  const worldH = Math.max(140, scene.height) + PAD.top + PAD.bottom + laneDepth;
  // Arcs that skip nodes rise above the top row. Fit them below the step banner (about 40 px tall)
  // by framing extra room above the world; nodes keep their world positions.
  const arcRoom = Math.max(0, -(scene.top ?? 0) - PAD.top + ARC_MARGIN);
  const fitScale = Math.min(1.15, (box.width - 20) / worldW, (box.height - 70) / (worldH + arcRoom));
  const fit = {
    scale: fitScale,
    x: (box.width - worldW * fitScale) / 2,
    y: Math.max(56, (box.height - (worldH + arcRoom) * fitScale) / 2 + 24) + arcRoom * fitScale,
  };
  const [manual, setManual] = useState<{ scale: number; x: number; y: number } | null>(null);
  const camera = manual ?? fit;
  const drag = useRef<{ x: number; y: number; cam: typeof camera } | null>(null);
  const zoomBy = (factor: number) => setManual((current) => {
    const base = current ?? fit;
    const scale = Math.min(2.5, Math.max(0.2, base.scale * factor));
    const cx = box.width / 2;
    const cy = box.height / 2;
    return { scale, x: cx - ((cx - base.x) * scale) / base.scale, y: cy - ((cy - base.y) * scale) / base.scale };
  });

  const markerId = 'cc-uni-arrow';
  const nodesById = new Map(frame.nodes.map((node) => [node.id, node]));
  const step = frame.annotation;

  return (
    <div
      ref={stageRef}
      className="relative h-full w-full touch-none overflow-hidden bg-stage-board [background-image:radial-gradient(#24365f_1px,transparent_1px)] [background-size:20px_20px]"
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
      <div className="absolute left-3 top-3 z-20"><ViewToggle view={view} onViewChange={onViewChange} /></div>

      <div className="pointer-events-none absolute inset-x-0 top-14 z-20 grid justify-items-center px-4" aria-live="polite">
        {(banner || step?.title) && (
          <motion.p
            key={banner ?? step?.title}
            initial={{ y: -6 }}
            animate={{ y: 0 }}
            transition={{ duration: 0.2 }}
            className={cn(glass, 'col-start-1 row-start-1 max-w-[min(680px,100%)] truncate rounded-full px-3.5 py-1 text-center text-[12.5px]', banner ? 'border-danger/50 text-danger' : 'text-ink')}
            title={banner ?? step?.explanation}
          >
            <span className={cn('mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full align-middle', banner ? 'bg-danger' : 'bg-gold')} />
            {banner ?? step?.title}
          </motion.p>
        )}
      </div>

      <AnimatePresence>
        {frame.ub_warning && !emptyMessage && (
          <motion.div
            key={frame.ub_warning}
            initial={{ y: -4 }}
            animate={{ y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0 } }}
            transition={{ duration: 0.2 }}
            className="absolute inset-x-0 top-[88px] z-20 flex justify-center px-4"
            role="status"
          >
            <div className="flex max-w-[min(620px,100%)] items-center gap-2 rounded-full border border-warn bg-stage-changed py-1 pl-3 pr-1 text-[12px] text-warn shadow-[0_8px_20px_-10px_rgba(0,0,0,0.9)] backdrop-blur">
              <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="font-semibold">Undefined behaviour</span>
              <span className="truncate text-warn/90">{frame.ub_warning}</span>
              {onExplainUb && (
                <button
                  type="button"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => onExplainUb(frame.ub_warning!)}
                  className="shrink-0 rounded-full border border-warn/50 px-2 py-0.5 text-[11px] font-medium text-warn transition-colors hover:bg-warn/20"
                >
                  Why is this dangerous?
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {emptyMessage ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center px-6">
          <div className={cn(glass, 'max-w-md rounded-xl border-warn/40 px-4 py-3 text-center text-[13px] text-warn')} role="status">
            {emptyMessage}
          </div>
        </div>
      ) : frame.nodes.length === 0 && (
        <p className="absolute inset-0 grid place-items-center px-6 text-center text-[12.5px] text-ink-dim">
          Nothing in memory yet. Arrays, structs and heap blocks appear here as the program creates them.
        </p>
      )}

      <motion.div
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: worldW, height: worldH }}
        initial={false}
        animate={camera}
        transition={drag.current ? { duration: 0 } : SPRING}
      >
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={worldW} height={worldH} aria-hidden>
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={WIRE.rest} />
            </marker>
            <marker id={`${markerId}-hot`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={WIRE.goldSoft} />
            </marker>
            <marker id={`${markerId}-old`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={WIRE.old} />
            </marker>
            <marker id={`${markerId}-bad`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={WIRE.danger} />
            </marker>
            <marker id={`${markerId}-back`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill={WIRE.back} />
            </marker>
            <marker id={`${markerId}-was`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" orient="auto">
              <path d="M2 2 L8 8 M8 2 L2 8" stroke={WIRE.old} strokeWidth={1.8} strokeLinecap="round" />
            </marker>
          </defs>
          {stepRewires.map((change) => {
            const fromNode = nodesById.get(change.from);
            const fromBox = scene.boxes.get(change.from);
            const oldBox = change.was ? scene.boxes.get(change.was) : undefined;
            if (!change.was || change.was === change.from || !fromNode || fromNode.freed || !fromBox || !oldBox || isFolded(fromNode, change.field, fromBox.fold)) return null;
            return (
              <GhostWire
                key={`ghost-${change.key}-${frame.step}`}
                from={positions.current.get(change.from)!}
                fromNode={fromNode}
                fromBox={fromBox}
                field={change.field}
                to={positions.current.get(change.was)!}
                toBox={oldBox}
                delay={cueDelay}
                markerId={markerId}
              />
            );
          })}
          {frame.edges.map((edge) => {
            if (!edge.to) return null;
            const fromNode = nodesById.get(edge.from);
            const toNode = nodesById.get(edge.to);
            const fromBox = scene.boxes.get(edge.from);
            const toBox = scene.boxes.get(edge.to);
            if (!fromNode || !fromBox || !toBox || fromNode.freed || isFolded(fromNode, edge.field, fromBox.fold)) return null;
            const key = `${edge.from}|${edge.field}`;
            const oldId = retargeted.get(key);
            const oldBox = oldId ? scene.boxes.get(oldId) : undefined;
            return (
              <Wire
                key={key}
                id={key}
                from={positions.current.get(edge.from)!}
                fromNode={fromNode}
                fromBox={fromBox}
                field={edge.field}
                to={positions.current.get(edge.to)!}
                toBox={toBox}
                oldTo={oldBox ? positions.current.get(oldId!) : undefined}
                oldBox={oldBox}
                progress={oldBox ? progress : undefined}
                dangling={Boolean(toNode?.freed)}
                markerId={markerId}
                lane={scene.lanes?.get(key) ?? 0}
                stale={isDeadCell(fromNode, fromNode.fields.findIndex((item) => item.name === edge.field))}
              />
            );
          })}
        </svg>

        {/* Structure labels: what auto-detection decided */}
        {scene.structures.filter((item) => item.ids.length > 1 || ARRAY_KINDS.has(item.kind)).map((item) => (
          <motion.div
            key={`s-${item.ids[0]}`}
            className="absolute left-0 top-0 whitespace-nowrap font-mono text-[11.5px] uppercase tracking-wider text-ink-muted"
            initial={false}
            animate={{ x: item.x + PAD.left, y: item.y + item.h + PAD.top + 22 }}
            transition={SPRING}
          >
            {KIND_LABEL[item.kind]}
          </motion.div>
        ))}

        <AnimatePresence>
          {frame.nodes.map((node) => {
            const nodeBox = scene.boxes.get(node.id);
            if (!nodeBox) return null;
            return (
              <NodeView
                key={node.id}
                node={node}
                before={prevNodes.get(node.id)}
                box={nodeBox}
                pos={positions.current.get(node.id)!}
                changed={changed.get(node.id) ?? new Set()}
                cursors={frame.cursors.filter((cursor) => cursor.array === node.id)}
                hot={fresh.has(node.id) && Boolean(prevFrame)}
                alert={node.id === alertNode}
                pointed={pointed.whole.has(node.id)}
                pointedCells={pointed.cells.get(node.id) ?? NO_CELLS}
                label={heapLabels.get(node.id)}
                prevCursors={(prevFrame?.cursors ?? []).filter((cursor) => cursor.array === node.id)}
                stepKey={frame.step}
                expanded={expanded?.has(node.id) ?? false}
                onToggleFold={onToggleFold}
              />
            );
          })}
        </AnimatePresence>

        <AnimatePresence>
          {badges.spots.map((badge) => {
            const color = badge.dangling ? WIRE.danger : roleColor(badge.name);
            const where = badge.count > 1 ? `held by ${badge.count} calls: ${badge.frames.join(' › ')}` : `in ${badge.frames[0]}()`;
            return (
              <motion.div
                key={badge.key}
                data-badge={badge.name}
                className={cn(
                  'absolute left-0 top-0 whitespace-nowrap rounded-full border px-2 font-mono text-[11px] font-medium leading-[18px]',
                  badge.isNull ? 'border-dashed bg-stage-board' : 'bg-stage-board',
                )}
                style={{
                  color,
                  borderColor: color,
                  // The running call's pointer is filled, so the active recursion level stands out.
                  backgroundColor: badge.active ? `color-mix(in srgb, ${color} 24%, #0b1530)` : undefined,
                  height: BADGE_H,
                }}
                title={badge.isNull ? `${badge.name} is NULL now; it last pointed here (${where})` : `${badge.name} (${where})`}
                initial={{ x: badge.x + PAD.left, y: badge.y + PAD.top - 8 }}
                animate={{ scale: 1, x: badge.x + PAD.left, y: badge.y + PAD.top }}
                exit={{ scale: 0, transition: { duration: 0.2 } }}
                transition={SPRING}
              >
                {badge.text}
              </motion.div>
            );
          })}
        </AnimatePresence>

        <AnimatePresence>
          {stepRewires.map((change, i) => {
            const fromBox = scene.boxes.get(change.from);
            if (!fromBox || nodesById.get(change.from)?.freed) return null;
            const slot = stepRewires.slice(0, i).filter((other) => other.from === change.from).length;
            return (
              <RewireChip
                key={`chip-${change.key}-${frame.step}`}
                pos={positions.current.get(change.from)!}
                box={fromBox}
                slot={slot}
                text={change.caption}
                delay={cueDelay}
              />
            );
          })}
        </AnimatePresence>
      </motion.div>

      {badges.strip.length > 0 && (
        <div className={cn(glass, 'absolute bottom-3 left-3 z-20 hidden max-w-[50%] items-center gap-1.5 overflow-hidden px-2 py-1 font-mono text-[11px] sm:flex')}>
          <span className="text-ink-dim">⏚ NULL</span>
          {badges.strip.map((item) => <span key={item.key} style={{ color: roleColor(item.name) }}>{item.label}</span>)}
        </div>
      )}

      <div className={cn(glass, 'absolute bottom-3 right-3 z-20 flex items-center overflow-hidden')} role="group" aria-label="Zoom">
        <button type="button" className="grid h-7 w-7 place-items-center text-ink-muted hover:bg-stage-raised hover:text-ink" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}><Minus className="h-3.5 w-3.5" /></button>
        <span className="w-11 text-center font-mono text-[11px] tabular-nums text-ink-muted">{Math.round(camera.scale * 100)}%</span>
        <button type="button" className="grid h-7 w-7 place-items-center text-ink-muted hover:bg-stage-raised hover:text-ink" aria-label="Zoom in" onClick={() => zoomBy(1.2)}><Plus className="h-3.5 w-3.5" /></button>
        <span className="h-4 w-px bg-stage-line" />
        <button type="button" className={cn('grid h-7 w-7 place-items-center hover:bg-stage-raised', manual ? 'text-gold' : 'text-ink-muted')} aria-label="Fit to view" title="Fit to view (auto-follow)" onClick={() => setManual(null)}><Maximize className="h-3.5 w-3.5" /></button>
      </div>
    </div>
  );
}
