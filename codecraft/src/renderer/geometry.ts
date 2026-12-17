/** Sizes and arrow routing for the universal renderer (world units = px at zoom 1). */
import type { FrameField, FrameNode } from '@/lib/trace';

export type Pt = { x: number; y: number };
/** Which way an arrow leaves its socket. */
export type SocketDir = 'right' | 'down' | 'left';
export type NodeStyle = 'cells' | 'struct' | 'tree' | 'stack' | 'matrix';
export type Rect = { x: number; y: number; w: number; h: number };

export const CELL_W = 60;
export const CELL_H = 46;
export const CELLS_LABEL = 18; // name above the cells
export const CELLS_INDEX = 30; // index + cursor labels below
export const STRUCT_W = 172;
export const STRUCT_HEADER = 24;
export const STRUCT_ROW = 22;
export const STRUCT_MAX_ROWS = 8;
/** Tree nodes are circles: TREE_W is the diameter. */
export const TREE_W = 58;
export const TREE_H = 58;
/** Array stacks are drawn upright: [0] at the bottom, a `top` pointer at the side. */
export const STACK_CELL_W = 92;
export const STACK_CELL_H = 38;
export const STACK_GUTTER = 64; // room for the "top" pointer on the right
export const STACK_LABEL = 22;
export const STACK_BASE = 30; // floor line + "bottom" caption
/** 2D arrays (adjacency matrices) are a grid with row and column headers. */
export const MATRIX_CELL = 38;
export const MATRIX_HEAD = 22;
export const GAP_X = 64;
/** Vertical gap between tree levels: room for the address label, L/R ticks and NULL stubs. */
export const LEVEL_GAP = 72;
/** Minimum horizontal gap between neighbouring tree nodes (and empty child slots) on one level. */
export const TREE_SEP = 34;
/** Length of the dashed stub drawn from a NULL left/right socket. */
export const NULL_STUB = 14;
/** Extra depth per lane for arrows that loop under a row, so nested back-arrows never share a curve. */
export const LANE_GAP = 18;

/** Fields that point back along a structure (drawn thinner, `prev` leaves from the left edge). */
const BACK_FIELDS = new Set(['prev', 'parent', 'pred', 'back']);
export type EdgeRole = 'link' | 'back';
export const edgeRole = (field: string): EdgeRole => (BACK_FIELDS.has(field) ? 'back' : 'link');

/**
 * The rows a struct card shows, in field order. Past STRUCT_MAX_ROWS, pointer fields are kept first
 * and data fields fill the rest, so an arrow never starts from a row that is not drawn.
 */
export function structRows(node: FrameNode): { shown: FrameField[]; hidden: number } {
  if (node.fields.length <= STRUCT_MAX_ROWS) return { shown: node.fields, hidden: 0 };
  const keep = new Set(node.fields.filter((field) => field.pointer).slice(0, STRUCT_MAX_ROWS));
  for (const field of node.fields) {
    if (keep.size >= STRUCT_MAX_ROWS) break;
    keep.add(field);
  }
  const shown = node.fields.filter((field) => keep.has(field));
  return { shown, hidden: node.fields.length - shown.length };
}

export const isArrayNode = (node: FrameNode) =>
  node.fields.length > 0 && node.fields.every((field) => /^\[\d+\]$/.test(field.name));

/** "{0, 1, 1}" -> ["0", "1", "1"]; anything else -> null. */
export function braceList(value: string): string[] | null {
  const match = /^\{(.*)\}$/.exec(value.trim());
  if (!match || match[1].includes('{')) return null;
  return match[1].split(',').map((item) => item.trim());
}

/** A 2D array: every element is itself a list of scalars ("int adj[5][5]"). */
export const isMatrixNode = (node: FrameNode) =>
  isArrayNode(node) && node.fields.every((field) => !field.pointer && braceList(field.value) !== null);

export const matrixOf = (node: FrameNode): string[][] => node.fields.map((field) => braceList(field.value) ?? []);

/** A cell past its owner's count (`mh->size`): stale, not part of the structure. */
export const isDeadCell = (node: FrameNode, index: number) => typeof node.used === 'number' && index >= node.used;

/** A trailing run of unused cells this long folds into one `+N unused` chip. */
export const FOLD_MIN = 3;

/** A `char` array (`char s[50]`, `unsigned char buf[8]`): a string buffer. */
export const isCharArray = (node: FrameNode) => /^(?:(?:un)?signed\s+)?char\s*\[/.test(node.type);

/** A zero cell: an int 0, or a `'\0'` byte. */
export const isZeroValue = (value: string) => value === '0' || value === "'\\0'";

/**
 * Where an array's trailing run of unused cells starts, when the run is long enough to fold. Unused:
 * past `used`, never written (`?`), or, in a `char` array, the zero bytes after the string (its
 * terminator stays in view). Cells up to `keep` (an index cursor) always stay visible.
 */
export function foldStart(node: FrameNode, keep = -1): number | undefined {
  const n = node.fields.length;
  const chars = isCharArray(node);
  const unused = (i: number) => isDeadCell(node, i) || node.fields[i].value === '?' || (chars && isZeroValue(node.fields[i].value));
  let from = n;
  while (from > 0 && unused(from - 1)) from -= 1;
  if (chars && from < n && isZeroValue(node.fields[from].value)) from += 1;
  from = Math.max(from, Math.min(n, keep + 1));
  return n - from >= FOLD_MIN ? from : undefined;
}

/** Cell slots drawn: the cells before the fold, plus the chip. */
const cellSlots = (node: FrameNode, fold?: number) => (fold === undefined ? Math.max(1, node.fields.length) : fold + 1);

/** Rows of an upright stack: the cells below the fold, plus the chip on top. */
export const stackRows = (node: FrameNode, fold?: number) => cellSlots(node, fold);

/** A cell folded into the chip: its arrow is not drawn. */
export const isFolded = (node: FrameNode, field: string, fold?: number) =>
  fold !== undefined && node.fields.findIndex((item) => item.name === field) >= fold;

export function sizeOf(node: FrameNode, style: NodeStyle, cellW = CELL_W, fold?: number): { w: number; h: number } {
  if (style === 'cells') return { w: cellSlots(node, fold) * cellW, h: CELLS_LABEL + CELL_H + CELLS_INDEX };
  if (style === 'tree') return { w: TREE_W, h: TREE_H };
  if (style === 'stack') return { w: STACK_CELL_W + STACK_GUTTER, h: STACK_LABEL + stackRows(node, fold) * STACK_CELL_H + STACK_BASE };
  if (style === 'matrix') {
    const cols = Math.max(1, ...matrixOf(node).map((row) => row.length));
    return { w: MATRIX_HEAD + cols * MATRIX_CELL, h: CELLS_LABEL + MATRIX_HEAD + Math.max(1, node.fields.length) * MATRIX_CELL };
  }
  const { shown, hidden } = structRows(node);
  const rows = Math.max(1, shown.length) + (hidden ? 1 : 0);
  return { w: STRUCT_W, h: STRUCT_HEADER + rows * STRUCT_ROW + 6 };
}

/** Where a pointer field's arrow starts, relative to the node's top-left, and which way it leaves. */
export function socketOf(node: FrameNode, style: NodeStyle, field: string, cellW = CELL_W, fold?: number): { at: Pt; dir: SocketDir } {
  const found = node.fields.findIndex((item) => item.name === field);
  const index = fold !== undefined && found >= fold ? fold : found;
  if (style === 'cells') {
    return { at: { x: index * cellW + cellW / 2, y: CELLS_LABEL + CELL_H - 6 }, dir: 'down' };
  }
  if (style === 'stack') {
    // Cell i sits (rows - 1 - i) rows below the label: [0] is at the bottom, the fold chip on top.
    const row = stackRows(node, fold) - 1 - Math.max(0, index);
    return { at: { x: STACK_CELL_W - 8, y: STACK_LABEL + row * STACK_CELL_H + STACK_CELL_H / 2 }, dir: 'right' };
  }
  if (style === 'matrix') return { at: { x: MATRIX_HEAD, y: CELLS_LABEL + MATRIX_HEAD }, dir: 'right' };
  if (style === 'tree') {
    // Sockets sit on the circle's rim at 7 and 5 o'clock (45 degrees below the centre line).
    const r = TREE_W / 2;
    const rim = r * Math.SQRT1_2;
    const pointers = node.fields.filter((item) => item.pointer).map((item) => item.name);
    const slot = pointers.indexOf(field);
    if (field === 'left' || (slot === 0 && !pointers.includes('left'))) return { at: { x: r - rim, y: r + rim }, dir: 'down' };
    if (field === 'right' || (slot === 1 && !pointers.includes('right'))) return { at: { x: r + rim, y: r + rim }, dir: 'down' };
    return { at: { x: TREE_W, y: r }, dir: 'right' };
  }
  const { shown } = structRows(node);
  const shownIndex = shown.findIndex((item) => item.name === field);
  const row = shownIndex >= 0 ? shownIndex : Math.max(0, Math.min(index, shown.length - 1));
  const y = STRUCT_HEADER + row * STRUCT_ROW + STRUCT_ROW / 2 + 3;
  // A back-pointer (`prev`) leaves from the left edge, so it runs straight to the node before it.
  if (edgeRole(field) === 'back') return { at: { x: 10, y }, dir: 'left' };
  return { at: { x: STRUCT_W - 10, y }, dir: 'right' };
}

/**
 * A NULL child pointer: a short stub leaving the socket down and outward (45 degrees), away from
 * the sibling side, ending in a small ground bar. Points are relative to the node's top-left.
 */
export function nullStub(at: Pt, side: 'left' | 'right'): { from: Pt; to: Pt; bar: [Pt, Pt] } {
  const run = (NULL_STUB * Math.SQRT1_2) * (side === 'left' ? -1 : 1);
  const to = { x: at.x + run, y: at.y + NULL_STUB * Math.SQRT1_2 };
  return { from: at, to, bar: [{ x: to.x - 4, y: to.y }, { x: to.x + 4, y: to.y }] };
}

/** `under`: loops below the row (back-pointers); `over`: arcs above it (skipping nodes in between). */
export type Route = { c1: Pt; c2: Pt; end: Pt; under: boolean; over?: boolean };

/**
 * A pointer to a node further along its own row, past at least one node in between (more than one
 * GAP_X away): drawn as an arc over the row instead of a straight line behind the skipped cards.
 */
export const SKIP_X = GAP_X + 56;
/** How far above the target's top edge an over-the-row arc's control points sit (lane 0). */
const OVER_LIFT = 120;
/**
 * Over-the-row arcs rise and descend in the gaps between cards and enter the target through the
 * side of its header, never its top edge: pointer badges sit on top edges.
 */
const OVER_ENTRY_Y = 12;
const OVER_DESCENT = 40;
/** How far past the socket an over-the-row arc starts climbing: steep, so it clears the next card's badge. */
const OVER_CLIMB = 40;

const sameRow = (s: Pt, t: Rect) => s.y >= t.y && s.y <= t.y + t.h;

/**
 * Cubic from a socket to a target box. Forward targets are entered from the left,
 * targets below from the top, and backward targets from underneath so arrows never
 * cut through the row they skip; targets further along the same row, past nodes in between,
 * are reached by an arc over the row. `lane` pushes an under-the-row arc deeper and an
 * over-the-row arc higher (LANE_GAP per lane), so overlapping arcs nest instead of sharing a curve.
 */
export function routeTo(s: Pt, dir: SocketDir, t: Rect, lane = 0): Route {
  const cx = t.x + t.w / 2;
  const deeper = lane * LANE_GAP;
  if (dir === 'down') {
    if (t.y >= s.y + 12) {
      const end = { x: cx, y: t.y };
      const pull = Math.max(24, (end.y - s.y) * 0.5);
      return { c1: { x: s.x, y: s.y + pull }, c2: { x: end.x, y: end.y - pull }, end, under: false };
    }
    const end = { x: cx, y: t.y + t.h };
    const dip = Math.max(s.y, end.y) + 70 + deeper;
    return { c1: { x: s.x, y: dip }, c2: { x: end.x, y: dip }, end, under: true };
  }
  if (dir === 'left') {
    // Mirror of 'right': a target further left is entered through its right edge, or from above
    // when nodes sit in between.
    if (sameRow(s, t) && s.x - (t.x + t.w) > SKIP_X) {
      const end = { x: t.x + t.w, y: t.y + OVER_ENTRY_Y };
      const lift = t.y - OVER_LIFT - deeper;
      return { c1: { x: s.x - OVER_CLIMB, y: lift }, c2: { x: end.x + OVER_DESCENT, y: lift }, end, under: false, over: true };
    }
    if (t.x + t.w <= s.x - 16) {
      const end = { x: t.x + t.w, y: Math.min(Math.max(s.y, t.y + 14), t.y + t.h - 14) };
      const pull = Math.max(30, (s.x - end.x) * 0.45);
      return { c1: { x: s.x - pull, y: s.y }, c2: { x: end.x + pull, y: end.y }, end, under: false };
    }
    if (t.y > s.y + 30) {
      const end = { x: cx, y: t.y };
      return { c1: { x: s.x - 60, y: s.y }, c2: { x: end.x, y: end.y - 70 }, end, under: false };
    }
    const end = { x: cx - (t.w * 0.12), y: t.y + t.h };
    const dip = Math.max(s.y, end.y) + 78 + deeper;
    return { c1: { x: s.x - 54, y: dip }, c2: { x: end.x - 30, y: dip }, end, under: true };
  }
  if (sameRow(s, t) && t.x - s.x > SKIP_X) {
    const end = { x: t.x, y: t.y + OVER_ENTRY_Y };
    const lift = t.y - OVER_LIFT - deeper;
    return { c1: { x: s.x + OVER_CLIMB, y: lift }, c2: { x: end.x - OVER_DESCENT, y: lift }, end, under: false, over: true };
  }
  if (t.x >= s.x + 16) {
    const end = { x: t.x, y: Math.min(Math.max(s.y, t.y + 14), t.y + t.h - 14) };
    const pull = Math.max(30, (end.x - s.x) * 0.45);
    return { c1: { x: s.x + pull, y: s.y }, c2: { x: end.x - pull, y: end.y }, end, under: false };
  }
  if (t.y > s.y + 30) {
    const end = { x: cx, y: t.y };
    return { c1: { x: s.x + 60, y: s.y }, c2: { x: end.x, y: end.y - 70 }, end, under: false };
  }
  const end = { x: cx + (t.w * 0.12), y: t.y + t.h };
  const dip = Math.max(s.y, end.y) + 78 + deeper;
  return { c1: { x: s.x + 54, y: dip }, c2: { x: end.x + 30, y: dip }, end, under: true };
}

/** Pointer to its own node: a small loop out of the socket and back in at the top. */
export function selfLoop(s: Pt, box: Rect): Route {
  const end = { x: box.x + box.w * 0.6, y: box.y };
  return { c1: { x: s.x + 70, y: s.y - 10 }, c2: { x: end.x + 40, y: end.y - 70 }, end, under: false };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Retarget: blend control points, and swing the arrowhead along an arc between the two targets. */
export function morph(from: Route, to: Route, t: number): Route {
  const lift = from.under || to.under ? 80 : -80;
  const mid = { x: (from.end.x + to.end.x) / 2, y: (from.end.y + to.end.y) / 2 + lift };
  const u = 1 - t;
  return {
    c1: { x: lerp(from.c1.x, to.c1.x, t), y: lerp(from.c1.y, to.c1.y, t) },
    c2: { x: lerp(from.c2.x, to.c2.x, t), y: lerp(from.c2.y, to.c2.y, t) },
    end: {
      x: u * u * from.end.x + 2 * u * t * mid.x + t * t * to.end.x,
      y: u * u * from.end.y + 2 * u * t * mid.y + t * t * to.end.y,
    },
    under: to.under,
  };
}

/** The highest point (smallest y) a cubic from `s` along `r` reaches, sampled finely enough to draw by. */
export function routeTop(s: Pt, r: Route): number {
  let top = Math.min(s.y, r.end.y);
  for (let i = 1; i < 20; i += 1) {
    const t = i / 20;
    const u = 1 - t;
    top = Math.min(top, u * u * u * s.y + 3 * u * u * t * r.c1.y + 3 * u * t * t * r.c2.y + t * t * t * r.end.y);
  }
  return top;
}

export const pathOf = (s: Pt, r: Route) =>
  `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} C ${r.c1.x.toFixed(1)} ${r.c1.y.toFixed(1)}, ${r.c2.x.toFixed(1)} ${r.c2.y.toFixed(1)}, ${r.end.x.toFixed(1)} ${r.end.y.toFixed(1)}`;
