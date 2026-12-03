/** Sizes and arrow routing for the universal renderer (world units = px at zoom 1). */
import type { FrameNode } from '@/lib/trace';

export type Pt = { x: number; y: number };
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
export const LEVEL_GAP = 64;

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

export function sizeOf(node: FrameNode, style: NodeStyle, cellW = CELL_W): { w: number; h: number } {
  if (style === 'cells') return { w: Math.max(1, node.fields.length) * cellW, h: CELLS_LABEL + CELL_H + CELLS_INDEX };
  if (style === 'tree') return { w: TREE_W, h: TREE_H };
  if (style === 'stack') return { w: STACK_CELL_W + STACK_GUTTER, h: STACK_LABEL + Math.max(1, node.fields.length) * STACK_CELL_H + STACK_BASE };
  if (style === 'matrix') {
    const cols = Math.max(1, ...matrixOf(node).map((row) => row.length));
    return { w: MATRIX_HEAD + cols * MATRIX_CELL, h: CELLS_LABEL + MATRIX_HEAD + Math.max(1, node.fields.length) * MATRIX_CELL };
  }
  const rows = Math.min(STRUCT_MAX_ROWS, Math.max(1, node.fields.length)) + (node.fields.length > STRUCT_MAX_ROWS ? 1 : 0);
  return { w: STRUCT_W, h: STRUCT_HEADER + rows * STRUCT_ROW + 6 };
}

/** Where a pointer field's arrow starts, relative to the node's top-left, and which way it leaves. */
export function socketOf(node: FrameNode, style: NodeStyle, field: string, cellW = CELL_W): { at: Pt; dir: 'right' | 'down' } {
  const index = node.fields.findIndex((item) => item.name === field);
  if (style === 'cells') {
    return { at: { x: index * cellW + cellW / 2, y: CELLS_LABEL + CELL_H - 6 }, dir: 'down' };
  }
  if (style === 'stack') {
    // Cell i sits (n - 1 - i) rows below the label: [0] is at the bottom.
    const row = node.fields.length - 1 - Math.max(0, index);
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
  const row = Math.min(index, STRUCT_MAX_ROWS - 1);
  return { at: { x: STRUCT_W - 10, y: STRUCT_HEADER + row * STRUCT_ROW + STRUCT_ROW / 2 + 3 }, dir: 'right' };
}

export type Route = { c1: Pt; c2: Pt; end: Pt; under: boolean };

/**
 * Cubic from a socket to a target box. Forward targets are entered from the left,
 * targets below from the top, and backward targets from underneath so arrows never
 * cut through the row they skip.
 */
export function routeTo(s: Pt, dir: 'right' | 'down', t: Rect): Route {
  const cx = t.x + t.w / 2;
  if (dir === 'down') {
    if (t.y >= s.y + 12) {
      const end = { x: cx, y: t.y };
      const pull = Math.max(24, (end.y - s.y) * 0.5);
      return { c1: { x: s.x, y: s.y + pull }, c2: { x: end.x, y: end.y - pull }, end, under: false };
    }
    const end = { x: cx, y: t.y + t.h };
    const dip = Math.max(s.y, end.y) + 70;
    return { c1: { x: s.x, y: dip }, c2: { x: end.x, y: dip }, end, under: true };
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
  const dip = Math.max(s.y, end.y) + 78;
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

export const pathOf = (s: Pt, r: Route) =>
  `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} C ${r.c1.x.toFixed(1)} ${r.c1.y.toFixed(1)}, ${r.c2.x.toFixed(1)} ${r.c2.y.toFixed(1)}, ${r.end.x.toFixed(1)} ${r.end.y.toFixed(1)}`;
