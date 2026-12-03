'use client';
import {
  AnimatePresence, animate, motion, motionValue, useMotionValue, useTransform,
  type AnimationPlaybackControls, type MotionValue,
} from 'framer-motion';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { FrameNode, TraceFrame } from '@/lib/trace';
import type { ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';
import {
  CELLS_INDEX, CELLS_LABEL, CELL_H, MATRIX_CELL, MATRIX_HEAD, STACK_CELL_H, STACK_CELL_W, STACK_LABEL, STRUCT_HEADER, STRUCT_MAX_ROWS,
  STRUCT_ROW, TREE_W, matrixOf, morph, pathOf, routeTo, selfLoop, socketOf, type Rect, type Route,
} from '@/src/renderer/geometry';
import { ARRAY_KINDS, type Box, type Scene, type StructureKind } from '@/src/renderer/scene';
import { roleColor } from '@/src/utils/listModel';
import { glass, ViewToggle } from './ViewToggle';

const SPRING = { type: 'spring', stiffness: 300, damping: 28 } as const;
const PAD = { top: 84, left: 36, right: 36, bottom: 64 };
const BADGE_H = 20;

const KIND_LABEL: Record<StructureKind, string> = {
  array: 'array',
  stack: 'stack · LIFO',
  queue: 'queue · FIFO',
  matrix: '2D array · adjacency matrix',
  struct: 'struct',
  list: 'singly linked list',
  dlist: 'doubly linked list',
  tree: 'binary tree · Reingold–Tilford',
  buckets: 'array of lists',
  graph: 'graph · force-directed',
};

type XY = { x: MotionValue<number>; y: MotionValue<number> };
const DONE = motionValue(1);
const NO_CELLS: ReadonlySet<string> = new Set();
/** Light-yellow wash for whatever is being pointed at (a node, or one cell). */
const POINTED_BG = 'bg-[#3b3519]';
const POINTED_FILL = 'bg-point/[0.24]';
const POINTED_RING = 'border-point/80 shadow-[0_0_0_4px_rgba(253,230,138,0.22)]';

const shortAddr = (value: string) => (value.startsWith('0x') && value.length > 7 ? `0x…${value.slice(-4)}` : value);

function Value({ value, pointer }: { value: string; pointer: boolean }) {
  if (value === '?') return <span className="italic text-ink-dim" title="Not written yet">?</span>;
  if (value === 'NULL') return <span className="text-ink-muted"><span aria-hidden className="mr-0.5">⏚</span>NULL</span>;
  if (pointer && value.startsWith('0x')) return <span className="text-gold">{shortAddr(value)}</span>;
  return <span className="text-ink">{value}</span>;
}

/** An index variable pointing at a cell: a small coloured pill, e.g. "▲ j". */
function CursorPin({ name, direction = 'up' }: { name: string; direction?: 'up' | 'left' }) {
  const color = roleColor(name);
  return (
    <span
      className="inline-flex items-center gap-0.5 rounded-full border bg-obsidian px-1.5 font-mono text-[10.5px] font-medium leading-[15px]"
      style={{ color, borderColor: `${color}66` }}
    >
      <span aria-hidden className="text-[8px]">{direction === 'up' ? '▲' : '◀'}</span>{name}
    </span>
  );
}

/* ---------------------------------------------------------------- stack (LIFO, drawn upright) */

const CELL_SPRING = { type: 'spring', stiffness: 420, damping: 30 } as const;

/**
 * An array stack: [0] sits on the floor, live cells (0..top) are solid, slots above `top` are
 * dashed and show the stale value still in memory. Pushed cells drop in from above, popped cells
 * lift off, and the `top` pin slides to its new row.
 */
function StackBody({ node, box, changed, pointedCells, label }: { node: FrameNode; box: Box; changed: Set<string>; pointedCells: ReadonlySet<string>; label: string }) {
  const n = node.fields.length;
  const top = box.top ?? n - 1;
  const rowY = (i: number) => (n - 1 - i) * STACK_CELL_H;
  const pinY = top >= 0 ? rowY(top) + STACK_CELL_H / 2 : n * STACK_CELL_H + 4;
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
        <span className={cn('shrink-0 text-[10px]', top < 0 || top >= n - 1 ? 'text-warn' : 'text-ink-dim')}>{state}</span>
      </div>
      {/* The container is open at the top, like a real stack of plates. */}
      <div className="relative rounded-b-xl border-x-2 border-b-[3px] border-line-strong" style={{ width: STACK_CELL_W, height: n * STACK_CELL_H }}>
        {node.fields.map((field, i) => (
          <div
            key={`slot-${field.name}`}
            className="absolute inset-x-1.5 flex items-center justify-between rounded-md border border-dashed border-line px-2 text-[11px]"
            style={{ top: rowY(i) + 3, height: STACK_CELL_H - 6 }}
          >
            <span className="text-ink-dim">{i}</span>
            {i > top && <span className="italic text-ink-dim/60" title="Still in memory, but no longer on the stack">{field.value}</span>}
          </div>
        ))}
        <AnimatePresence initial={false}>
          {node.fields.map((field, i) => (i > top ? null : (
            <motion.div
              key={`cell-${field.name}`}
              className={cn(
                'absolute inset-x-1.5 flex items-center justify-between rounded-md border bg-surface-raised px-2 text-[14px] shadow-[0_6px_14px_-10px_rgba(0,0,0,0.9)]',
                // The top cell is what `top` points at: light yellow, like any pointed-at cell.
                i === top || pointedCells.has(field.name) ? `border-point/80 ${POINTED_BG}` : 'border-line-strong',
                changed.has(field.name) && 'bg-gold/15',
              )}
              style={{ top: rowY(i) + 3, height: STACK_CELL_H - 6 }}
              initial={{ y: -STACK_CELL_H * 1.6, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -STACK_CELL_H * 1.6, opacity: 0, transition: { duration: 0.32, ease: [0.4, 0, 1, 1] } }}
              transition={CELL_SPRING}
            >
              <span className="text-[10.5px] text-ink-dim">{i}</span>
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
                'whitespace-nowrap rounded-full px-1.5 text-[10.5px] font-semibold leading-[16px]',
                action?.verb === 'push' ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger',
              )}
              initial={{ opacity: 0, x: -4 }}
              animate={{ opacity: action?.fresh ? 1 : 0.7, x: 0 }}
              transition={{ duration: 0.2 }}
            >
              {caption}
            </motion.span>
          )}
        </motion.div>
      </div>
      <div className="mt-1 text-center text-[10px] uppercase tracking-wider text-ink-dim" style={{ width: STACK_CELL_W }}>bottom</div>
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
          <span key={`c${c}`} className="grid place-items-center text-[10px] text-ink-dim" style={{ height: MATRIX_HEAD }}>{c}</span>
        ))}
        {rows.map((row, r) => [
          <span key={`r${r}`} className="grid place-items-center pr-1 text-[10px] text-ink-dim">{r}</span>,
          ...row.map((value, c) => {
            const on = value !== '0' && value !== '?';
            const flipped = old && old[r]?.[c] !== undefined && old[r][c] !== value;
            return (
              <span
                key={`${r}-${c}`}
                className={cn(
                  'grid place-items-center border-b border-r border-line text-[13px] transition-colors duration-500',
                  r === 0 && 'border-t', c === 0 && 'border-l',
                  on ? 'bg-gold/10 text-gold' : 'bg-surface text-ink-dim',
                  flipped && 'bg-gold/30 text-gold-soft',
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
};

/**
 * A row of cells. Index cursors are pins that slide between cells; a new value rolls into its
 * cell, and a value copied from another cell of the same array (arr[j] = arr[j + 1]) flies over.
 * Queues dim the cells outside front..rear and caption each enqueue / dequeue.
 */
function CellsBody({ node, before, box, ring, changed, cursors, prevCursors, cellPointed, label, stepKey }: CellsProps) {
  const n = node.fields.length;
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
      if (best >= 0) flights.push({ from: best, to: i, value: field.value });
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
        {caption && (
          <motion.span
            key={`${caption.text}-${stepKey}`}
            className={cn('shrink-0 rounded-full px-1.5 text-[10.5px] font-semibold leading-[15px]', caption.tone === 'ok' ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger')}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
          >
            {caption.text}
          </motion.span>
        )}
      </div>
      <div className={cn('relative flex rounded-lg border bg-surface', ring)} style={{ height: CELL_H }}>
        {node.fields.map((field, i) => {
          const dead = live !== null && !live(i);
          return (
            <div
              key={field.name}
              className={cn(
                'relative shrink-0 overflow-hidden border-r border-line text-[14px] first:rounded-l-[7px] last:rounded-r-[7px] last:border-r-0 transition-colors duration-500',
                cellPointed(field.name, i) && !dead && `${POINTED_FILL} shadow-[inset_0_0_0_2px_rgba(253,230,138,0.85)]`,
                changed.has(field.name) && 'bg-gold/15',
                dead && 'bg-obsidian/60',
              )}
              style={{ width: box.cellW }}
              title={dead ? `[${i}] = ${field.value} (not in the queue)` : `[${i}] = ${field.value}`}
            >
              <AnimatePresence initial={false}>
                <motion.span
                  key={field.value}
                  className={cn('absolute inset-0 grid place-items-center', dead && 'opacity-35')}
                  initial={{ y: -16, opacity: 0, scale: 0.8 }}
                  animate={{ y: 0, opacity: dead ? 0.35 : 1, scale: 1 }}
                  exit={{ y: 16, opacity: 0, transition: { duration: 0.18 } }}
                  transition={CELL_SPRING}
                >
                  <Value value={field.value} pointer={field.pointer} />
                </motion.span>
              </AnimatePresence>
              {field.pointer && field.value !== 'NULL' && (
                <span className="absolute bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full border-2 border-obsidian bg-gold" />
              )}
            </div>
          );
        })}
        <AnimatePresence>
          {flights.map((flight) => (
            <motion.span
              key={`${stepKey}-${flight.from}-${flight.to}`}
              className="pointer-events-none absolute left-0 top-0 z-10 grid place-items-center rounded-md border border-gold bg-gold/25 text-[14px] font-semibold text-gold-soft shadow-[0_8px_18px_-8px_rgba(245,158,11,0.9)]"
              style={{ width: box.cellW - 8, height: CELL_H - 10, marginTop: 5, marginLeft: 4 }}
              initial={{ x: flight.from * box.cellW, y: 0, opacity: 0 }}
              animate={{
                x: [flight.from * box.cellW, ((flight.from + flight.to) / 2) * box.cellW, flight.to * box.cellW],
                y: [0, -CELL_H * 0.9, 0],
                opacity: [0.95, 1, 0],
              }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6, times: [0, 0.5, 1], ease: 'easeInOut' }}
            >
              {flight.value}
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
      <div className="relative" style={{ height: CELLS_INDEX }}>
        <div className="flex">
          {node.fields.map((field, i) => (
            <div key={field.name} className="shrink-0 text-center text-[10px] leading-[14px] text-ink-dim" style={{ width: box.cellW }}>{i}</div>
          ))}
        </div>
        {cursors.map((cursor) => (
          <motion.div
            key={cursor.name}
            className="absolute left-0 top-[14px]"
            initial={false}
            animate={{ x: (cursor.index + 0.5) * box.cellW, y: (rank.get(cursor.name) ?? 0) * PIN_ROW }}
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
  const rim = r * Math.SQRT1_2;
  return (
    <div
      className={cn(
        'relative grid h-full w-full place-items-center rounded-full border-2 shadow-[0_10px_24px_-14px_rgba(0,0,0,0.95)] transition-[border-color,box-shadow,background-color] duration-300',
        pointed ? POINTED_BG : 'bg-surface-raised',
        ring,
        node.freed && 'border-dashed border-danger/60',
      )}
      title={`${node.type} at ${node.id}`}
    >
      <span className={cn('text-[16px] font-semibold leading-none', changed.has(key?.name ?? '') ? 'text-gold' : 'text-ink')}>{key?.value ?? '·'}</span>
      {extras.length > 0 && (
        <span className="absolute -right-3 -top-2 flex gap-0.5">
          {extras.map((field) => (
            <span
              key={field.name}
              className={cn('rounded-full border bg-obsidian px-1 text-[9.5px] leading-[14px]', changed.has(field.name) ? 'border-gold/60 text-gold' : 'border-line-strong text-ink-dim')}
              title={`${field.name} = ${field.value}`}
            >
              {field.name.length <= 3 ? field.name : field.name[0]}{field.value}
            </span>
          ))}
        </span>
      )}
      <span className="absolute -bottom-[15px] whitespace-nowrap text-[9px] text-ink-dim">{shortAddr(node.id)}</span>
      {node.fields.filter((field) => field.pointer).slice(0, 2).map((field, i) => (
        <span
          key={field.name}
          className={cn('absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-obsidian', field.value === 'NULL' ? 'bg-ink-dim' : 'bg-gold')}
          style={{ left: i === 0 ? r - rim : r + rim, top: r + rim }}
          title={`${field.name} = ${field.value}`}
        />
      ))}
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
};

function NodeView({ node, before, box, pos, changed, cursors, hot, alert, pointed, pointedCells, label, prevCursors, stepKey }: NodeProps) {
  const ring = alert
    ? 'border-danger shadow-[0_0_0_4px_rgba(240,97,109,0.22)]'
    : hot ? 'border-gold shadow-[0_0_0_4px_rgba(245,158,11,0.18)]'
      : pointed ? POINTED_RING : 'border-line-strong';
  const cellPointed = (name: string, i: number) => pointedCells.has(name) || cursors.some((cursor) => cursor.index === i);
  const common = {
    className: 'absolute left-0 top-0 font-mono',
    style: { x: pos.x, y: pos.y, width: box.w, height: box.h },
    initial: { opacity: 0, scale: 0.85 },
    animate: { opacity: node.freed ? 0.45 : 1, scale: 1 },
    exit: { opacity: 0, scale: 0.75, transition: { duration: 0.35 } },
    transition: { opacity: { duration: 0.3 }, scale: SPRING },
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
        <StackBody node={node} box={box} changed={changed} pointedCells={pointedCells} label={label ?? node.label ?? shortAddr(node.id)} />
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

  const shown = node.fields.slice(0, STRUCT_MAX_ROWS);
  return (
    <motion.div {...common}>
      <div className={cn('h-full overflow-hidden rounded-xl border shadow-[0_14px_30px_-18px_rgba(0,0,0,0.95)] transition-[border-color,box-shadow,background-color] duration-300', pointed && !node.freed ? POINTED_BG : 'bg-surface', ring, node.freed && 'border-dashed border-danger/60')}>
        <div className="flex items-center justify-between border-b border-line px-2.5 text-[10.5px]" style={{ height: STRUCT_HEADER }}>
          <span className="truncate text-ink-muted">{node.label ? `${node.label} · ` : ''}{node.type}</span>
          <span className={node.freed ? 'text-danger' : 'text-gold'}>{node.freed ? 'freed' : shortAddr(node.id)}</span>
        </div>
        {shown.map((field) => (
          <div
            key={field.name}
            className={cn('relative flex items-center justify-between gap-2 pl-2.5 pr-5 text-[12px] transition-colors duration-500', pointedCells.has(field.name) && POINTED_FILL, changed.has(field.name) && 'bg-gold/12')}
            style={{ height: STRUCT_ROW }}
          >
            <span className="truncate text-ink-dim">{field.name}</span>
            <span className="truncate"><Value value={field.value} pointer={field.pointer} /></span>
            {field.pointer && (
              <span className={cn('absolute right-[6px] top-1/2 h-2 w-2 -translate-y-1/2 rounded-full border-2 border-obsidian', field.value === 'NULL' || field.value === '?' ? 'bg-ink-dim' : 'bg-gold')} />
            )}
          </div>
        ))}
        {node.fields.length > STRUCT_MAX_ROWS && (
          <div className="px-2.5 text-[11px] text-ink-dim" style={{ height: STRUCT_ROW }}>+{node.fields.length - STRUCT_MAX_ROWS} more fields</div>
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
};

function Wire({ id, from, fromNode, fromBox, field, to, toBox, oldTo, oldBox, progress, dangling, markerId }: WireProps) {
  const socket = socketOf(fromNode, fromBox.style, field, fromBox.cellW);
  const self = fromBox.id === toBox.id;
  const t = progress ?? DONE;
  const before = oldTo ?? to;
  const d = useTransform([from.x, from.y, to.x, to.y, before.x, before.y, t], ([fx, fy, tx, ty, ox, oy, p]: number[]) => {
    const s = { x: fx + socket.at.x, y: fy + socket.at.y };
    const target: Rect = { x: tx, y: ty, w: toBox.w, h: toBox.h };
    const next: Route = self ? selfLoop(s, target) : routeTo(s, socket.dir, target);
    if (!oldTo || !oldBox || p >= 1) return pathOf(s, next);
    const prior = routeTo(s, socket.dir, { x: ox, y: oy, w: oldBox.w, h: oldBox.h });
    return pathOf(s, morph(prior, next, p));
  });
  const moving = Boolean(oldTo);
  return (
    <g data-wire={id}>
      {moving && <motion.path d={d} fill="none" stroke="#f59e0b" strokeWidth={9} strokeLinecap="round" opacity={0.2} style={{ filter: 'blur(3px)' }} />}
      <motion.path
        d={d}
        fill="none"
        stroke={dangling ? '#f0616d' : moving ? '#fbbf24' : '#f59e0b'}
        strokeWidth={moving ? 2.4 : 1.7}
        strokeDasharray={dangling ? '6 5' : undefined}
        strokeLinecap="round"
        markerEnd={`url(#${markerId}${dangling ? '-bad' : ''})`}
        initial={{ pathLength: 0, opacity: 0 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
      />
    </g>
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
};

function holderMap(frame: TraceFrame) {
  // Any address (node id or field address) -> the node that contains it.
  const owner = new Map<string, string>();
  frame.nodes.forEach((node) => {
    owner.set(node.id, node.id);
    node.fields.forEach((field) => { if (!owner.has(field.address)) owner.set(field.address, node.id); });
  });
  return owner;
}

export function UniversalStage({ frames, scenes, index, speed, view, onViewChange }: Props) {
  const frame = frames[index - 1] ?? frames[0];
  const scene = scenes[index - 1] ?? scenes[0];
  const prevFrame = frames[index - 2];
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

  /* --- retargeted pointers morph from their old target to the new one */
  const progress = useMotionValue(1);
  const [retargeted, setRetargeted] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const changes = new Map<string, string>();
    if (prevFrame && !reduce.current) {
      const before = new Map(prevFrame.edges.map((edge) => [`${edge.from}|${edge.field}`, edge.to]));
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
  }, [frame, prevFrame, scene, speed, progress]);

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

  /* --- role badges for pointer variables */
  const owner = useMemo(() => holderMap(frame), [frame]);
  const badges = useMemo(() => {
    const seenNames = new Map<string, number>();
    const stacks = new Map<string, number>();
    const nulls: { key: string; label: string; color: string }[] = [];
    const placed: { key: string; label: string; color: string; node: string; depth: number; dangling: boolean }[] = [];
    frame.stack_vars.forEach((variable) => {
      const pointerish = variable.type.includes('*') || /^0x[0-9a-f]+$/i.test(variable.value) || variable.value === 'NULL';
      if (!pointerish || variable.value === '?') return;
      const count = seenNames.get(variable.name) ?? 0;
      seenNames.set(variable.name, count + 1);
      const label = count ? `${variable.name} · ${variable.frame}` : variable.name;
      const key = `${variable.frame_depth ?? 0}:${variable.name}:${variable.address}`;
      const color = roleColor(variable.name);
      if (variable.value === 'NULL') { nulls.push({ key, label, color }); return; }
      const node = owner.get(variable.value);
      if (!node || !scene.boxes.has(node)) return;
      const target = frame.nodes.find((item) => item.id === node);
      if (target?.label === variable.name) return; // the array/struct is the variable itself
      const depth = stacks.get(node) ?? 0;
      stacks.set(node, depth + 1);
      placed.push({ key, label, color, node, depth, dangling: Boolean(target?.freed) });
    });
    return { placed, nulls };
  }, [frame, owner, scene]);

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
  const worldH = Math.max(140, scene.height) + PAD.top + PAD.bottom;
  const fitScale = Math.min(1.15, (box.width - 20) / worldW, (box.height - 70) / worldH);
  const fit = { scale: fitScale, x: (box.width - worldW * fitScale) / 2, y: Math.max(56, (box.height - worldH * fitScale) / 2 + 24) };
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
      <div className="absolute left-3 top-3 z-20"><ViewToggle view={view} onViewChange={onViewChange} /></div>

      <div className="pointer-events-none absolute inset-x-0 top-14 z-20 grid justify-items-center px-4" aria-live="polite">
        <AnimatePresence initial={false}>
          {(banner || step?.title) && (
            <motion.p
              key={banner ?? step?.title}
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={{ duration: 0.2 }}
              className={cn(glass, 'col-start-1 row-start-1 max-w-[min(680px,100%)] truncate rounded-full px-3.5 py-1 text-center text-[12.5px]', banner ? 'border-danger/50 text-danger' : 'text-ink')}
              title={banner ?? step?.explanation}
            >
              <span className={cn('mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full align-middle', banner ? 'bg-danger' : 'bg-gold')} />
              {banner ?? step?.title}
            </motion.p>
          )}
        </AnimatePresence>
      </div>

      {frame.nodes.length === 0 && (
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
              <path d="M0 0 L10 5 L0 10 z" fill="#f59e0b" />
            </marker>
            <marker id={`${markerId}-bad`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="#f0616d" />
            </marker>
          </defs>
          {frame.edges.map((edge) => {
            if (!edge.to) return null;
            const fromNode = nodesById.get(edge.from);
            const fromBox = scene.boxes.get(edge.from);
            const toBox = scene.boxes.get(edge.to);
            if (!fromNode || !fromBox || !toBox || fromNode.freed) return null;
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
                dangling={Boolean(nodesById.get(edge.to)?.freed)}
                markerId={markerId}
              />
            );
          })}
        </svg>

        {/* Structure labels: what auto-detection decided */}
        {scene.structures.filter((item) => item.ids.length > 1 || ARRAY_KINDS.has(item.kind)).map((item) => (
          <motion.div
            key={`s-${item.ids[0]}`}
            className="absolute left-0 top-0 whitespace-nowrap font-mono text-[10.5px] uppercase tracking-wider text-ink-dim"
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
              />
            );
          })}
        </AnimatePresence>

        <AnimatePresence>
          {badges.placed.map((badge) => {
            const target = scene.boxes.get(badge.node)!;
            return (
              <motion.div
                key={badge.key}
                className="absolute left-0 top-0 whitespace-nowrap rounded-full border bg-obsidian px-2 font-mono text-[11px] font-medium leading-[18px]"
                style={{ color: badge.dangling ? '#f0616d' : badge.color, borderColor: `${badge.dangling ? '#f0616d' : badge.color}66`, height: BADGE_H }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, x: target.x + PAD.left + 2, y: target.y + PAD.top - 6 - (badge.depth + 1) * (BADGE_H + 3) }}
                exit={{ opacity: 0, transition: { duration: 0.2 } }}
                transition={SPRING}
              >
                {badge.label}{badge.dangling && <span className="ml-1">dangling</span>}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </motion.div>

      {badges.nulls.length > 0 && (
        <div className={cn(glass, 'absolute bottom-3 left-3 z-20 hidden max-w-[50%] items-center gap-1.5 overflow-hidden px-2 py-1 font-mono text-[11px] sm:flex')}>
          <span className="text-ink-dim">⏚ NULL</span>
          {badges.nulls.map((item) => <span key={item.key} style={{ color: item.color }}>{item.label}</span>)}
        </div>
      )}

      <div className={cn(glass, 'absolute bottom-3 right-3 z-20 flex items-center overflow-hidden')} role="group" aria-label="Zoom">
        <button type="button" className="grid h-7 w-7 place-items-center text-ink-muted hover:bg-surface-hover hover:text-ink" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}><Minus className="h-3.5 w-3.5" /></button>
        <span className="w-11 text-center font-mono text-[11px] tabular-nums text-ink-muted">{Math.round(camera.scale * 100)}%</span>
        <button type="button" className="grid h-7 w-7 place-items-center text-ink-muted hover:bg-surface-hover hover:text-ink" aria-label="Zoom in" onClick={() => zoomBy(1.2)}><Plus className="h-3.5 w-3.5" /></button>
        <span className="h-4 w-px bg-line" />
        <button type="button" className={cn('grid h-7 w-7 place-items-center hover:bg-surface-hover', manual ? 'text-gold' : 'text-ink-muted')} aria-label="Fit to view" title="Fit to view (auto-follow)" onClick={() => setManual(null)}><Maximize className="h-3.5 w-3.5" /></button>
      </div>
    </div>
  );
}
