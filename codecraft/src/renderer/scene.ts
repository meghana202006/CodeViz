/**
 * Universal layout engine.
 *
 * Every frame is split into connected structures (nodes linked by pointers).
 * Each structure is classified and laid out with its own algorithm:
 *   array   -> contiguous cells            list / dlist -> a chain (prev arrows dip under)
 *   tree    -> Reingold–Tilford            buckets      -> chains hanging under array cells
 *   forest  -> an array whose slots hold trees (a Huffman min-heap): trees side by side under it
 *   graph   -> deterministic force-directed (warm-started from the previous frame)
 * Structures are then packed left to right in order of first appearance.
 *
 * Arrays owned by a struct with a count (`mh->size`) are live only in [0, used): stale pointers in
 * the cells past it do not join structures, and a long trailing run of unused cells folds into one
 * `+N unused` chip (unless the learner expanded it).
 *
 * `buildScenes` folds over the whole trace, so the picture at step k never depends
 * on how the learner got there (forward, backward or scrubbing).
 */
import type { FrameEdge, FrameNode, TraceFrame } from '@/lib/trace';
import type { ViewMode } from '@/lib/types';
import { persistOrder } from '@/src/utils/slotOrder';
import {
  CELL_W, FOLD_MIN, GAP_X, LEVEL_GAP, STRUCT_W, TREE_H, TREE_SEP, TREE_W, foldStart, isArrayNode, isZeroValue, isDeadCell, isFolded, isMatrixNode, routeTo, routeTop, sizeOf, socketOf, type NodeStyle, type Pt,
} from './geometry';

export type StructureKind =
  | 'array' | 'stack' | 'queue' | 'matrix' | 'struct' | 'list' | 'dlist' | 'tree' | 'forest' | 'buckets' | 'graph';

/** Kinds drawn from a single array block (labelled even when they are one node). */
export const ARRAY_KINDS: ReadonlySet<StructureKind> = new Set(['array', 'stack', 'queue', 'matrix']);

/** Index cursors that make an array a stack or a queue. */
const STACK_CURSORS = new Set(['top', 'sp']);
const QUEUE_CURSORS = new Set(['front', 'rear']);
/** Pointer variables that make a linked list a stack (drawn upright, newest on top). */
const STACK_POINTERS = new Set(['top', 'stack', 'stk', 'sp']);
const VERTICAL_GAP = 40;

/** What earlier frames taught us about each block, so a structure keeps its look for the whole trace. */
type Hints = { stackArrays: Set<string>; queueArrays: Set<string>; stackNodes: Set<string> };

export type Box = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  style: NodeStyle;
  cellW: number;
  kind: StructureKind;
  structure: number;
  /** Array stacks: index of the top element (-1 when empty). */
  top?: number;
  /** Array stacks: the last push/pop and the cell it touched (kept until the next one). */
  action?: { verb: 'push' | 'pop'; at: number; fresh: boolean };
  /** True when dimmed outside the active selection focus. */
  dimmed?: boolean;
  /** Arrays: cells from this index on are folded into one `+N unused` chip. */
  fold?: number;
  /** An unfolded stack or queue that has a fold: offers a button to fold it back. */
  refold?: boolean;
};

/** Stage areas (Auto view): read-only input arrays on top, the main structure, then detached pieces. */
export type StageArea = 'input' | 'main' | 'tray';

export type Structure = { kind: StructureKind; ids: string[]; x: number; y: number; w: number; h: number; area?: StageArea };

export type Scene = {
  boxes: Map<string, Box>;
  structures: Structure[];
  width: number;
  height: number;
  /** Lane of each arrow that loops under or arcs over its row, keyed `from|field` (absent = lane 0). */
  lanes?: Map<string, number>;
  /** Highest point any over-the-row arc reaches (negative = above the topmost box), for the camera fit. */
  top?: number;
  /** Top of the tray of detached pieces, when this step has any. */
  tray?: number;
};

/** How high the arcs that skip nodes rise above the scene (0 when none rise above the top box). */
export function arcTop(frame: TraceFrame, boxes: Map<string, Box>, lanes: Map<string, number>): number {
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  let top = 0;
  for (const edge of frame.edges) {
    if (!edge.to || edge.from === edge.to) continue;
    const node = nodes.get(edge.from);
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!node || node.freed || !from || !to || isFolded(node, edge.field, from.fold)) continue;
    const socket = socketOf(node, from.style, edge.field, from.cellW, from.fold);
    const s = { x: from.x + socket.at.x, y: from.y + socket.at.y };
    const route = routeTo(s, socket.dir, { x: to.x, y: to.y, w: to.w, h: to.h }, lanes.get(`${edge.from}|${edge.field}`) ?? 0);
    if (route.over) top = Math.min(top, routeTop(s, route));
  }
  return top;
}

/* ------------------------------------------------------------ arrow lanes */

/** Arcs on the same side of a row whose dips (or peaks) are this close vertically compete for space. */
const LANE_BAND = 40;

/**
 * Give every arrow that loops under a row (a back-pointer, a reversal's `curr->next = prev`, a
 * cycle) or arcs over it (a pointer skipping nodes) its own lane. Arcs on the same side of the
 * same band that overlap horizontally get different lanes;
 * shorter arcs take the inner lanes, so longer ones nest around them instead of crossing.
 * Pure: depends only on the frame and the final box positions.
 */
export function assignLanes(frame: TraceFrame, boxes: Map<string, Box>): Map<string, number> {
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  const arcs: { key: string; lo: number; hi: number; base: number; over: boolean }[] = [];
  for (const edge of frame.edges) {
    if (!edge.to || edge.from === edge.to) continue;
    const node = nodes.get(edge.from);
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!node || node.freed || !from || !to || isFolded(node, edge.field, from.fold)) continue;
    const socket = socketOf(node, from.style, edge.field, from.cellW, from.fold);
    const s = { x: from.x + socket.at.x, y: from.y + socket.at.y };
    const route = routeTo(s, socket.dir, { x: to.x, y: to.y, w: to.w, h: to.h });
    if (!route.under && !route.over) continue;
    const over = Boolean(route.over);
    const base = over ? Math.min(s.y, route.end.y) : Math.max(s.y, route.end.y);
    arcs.push({ key: `${edge.from}|${edge.field}`, lo: Math.min(s.x, route.end.x), hi: Math.max(s.x, route.end.x), base, over });
  }
  arcs.sort((a, b) => (a.hi - a.lo) - (b.hi - b.lo) || a.lo - b.lo || a.key.localeCompare(b.key));
  const lanes = new Map<string, number>();
  const placed: { lo: number; hi: number; base: number; over: boolean; lane: number }[] = [];
  for (const arc of arcs) {
    const taken = new Set(placed
      .filter((other) => other.over === arc.over && Math.abs(other.base - arc.base) < LANE_BAND && other.lo < arc.hi && arc.lo < other.hi)
      .map((other) => other.lane));
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    placed.push({ ...arc, lane });
    if (lane) lanes.set(arc.key, lane);
  }
  return lanes;
}

const STRUCTURE_GAP = 96;
const ROW_LIMIT = 1500;

/* ------------------------------------------------------------ graph helpers */

type Graph = {
  nodes: Map<string, FrameNode>;
  out: Map<string, FrameEdge[]>;
  indeg: Map<string, number>;
  /** Arrays whose trailing unused cells are folded: where the fold starts. */
  fold: Map<string, number>;
};

function graphOf(frame: TraceFrame, fold: Map<string, number> = new Map()): Graph {
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  const out = new Map<string, FrameEdge[]>();
  const indeg = new Map<string, number>();
  frame.nodes.forEach((node) => { out.set(node.id, []); indeg.set(node.id, 0); });
  for (const edge of frame.edges) {
    if (!edge.to || !nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    out.get(edge.from)!.push(edge);
    indeg.set(edge.to, (indeg.get(edge.to) ?? 0) + 1);
  }
  return { nodes, out, indeg, fold };
}

/** Undirected connected components, each listed in first-appearance order. */
export function components(frame: TraceFrame, age: Map<string, number>): string[][] {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  frame.nodes.forEach((node) => parent.set(node.id, node.id));
  for (const edge of frame.edges) {
    if (!edge.to || !parent.has(edge.from) || !parent.has(edge.to)) continue;
    const a = find(edge.from);
    const b = find(edge.to);
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map<string, string[]>();
  frame.nodes.forEach((node) => {
    const root = find(node.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(node.id);
  });
  const rank = (id: string) => age.get(id) ?? Number.MAX_SAFE_INTEGER;
  return [...groups.values()]
    .map((ids) => ids.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)))
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

/* ------------------------------------------------------------ classification */

const pointerNames = (node: FrameNode) => node.fields.filter((field) => field.pointer).map((field) => field.name);

/** A binary-tree node: it has `left` and `right` pointer fields. Always drawn as a circle. */
export const isBinaryNode = (node: FrameNode) => {
  const names = pointerNames(node);
  return names.includes('left') && names.includes('right');
};

export function classify(ids: string[], g: Graph, hints?: Hints): StructureKind {
  const nodes = ids.map((id) => g.nodes.get(id)!);
  if (nodes.length === 1) {
    if (isMatrixNode(nodes[0])) return 'matrix';
    if (hints?.stackArrays.has(nodes[0].id)) return 'stack';
    if (hints?.queueArrays.has(nodes[0].id)) return 'queue';
    if (isArrayNode(nodes[0])) return 'array';
    // A tree node detached for one step (mid-rotation) keeps its tree look.
    const names = nodes[0].fields.filter((field) => field.pointer).map((field) => field.name);
    return names.includes('left') && names.includes('right') ? 'tree' : 'struct';
  }
  const outDeg = (id: string) => g.out.get(id)!.length;
  const inDeg = (id: string) => g.indeg.get(id) ?? 0;

  const arrays = nodes.filter(isArrayNode);
  const others = nodes.filter((node) => !isArrayNode(node));
  // One array whose slots hold binary trees (a min-heap of Huffman nodes): decided by the nodes'
  // fields, not their degree, so leaves and merged trees look the same.
  if (arrays.length === 1 && !isMatrixNode(arrays[0]) && others.length && others.every(isBinaryNode)
    && others.every((node) => !g.out.get(node.id)!.some((edge) => edge.to === arrays[0].id))) {
    return 'forest';
  }
  if (arrays.length === 1 && others.length && others.every((node) => inDeg(node.id) <= 1 && outDeg(node.id) <= 1)
    && others.every((node) => !g.out.get(node.id)!.some((edge) => edge.to === arrays[0].id))) {
    return 'buckets';
  }
  if (arrays.length) return 'graph';

  // left/right fields make it a tree whatever its current shape: degenerate (10 -> 20 -> 30 before an
  // AVL rotation), or briefly cyclic / two-rooted in the middle of a rotation. The rotation then glides
  // inside one tree layout instead of jumping to a list or a force graph and back.
  const binary = nodes.every((node) => {
    const names = pointerNames(node);
    return names.includes('left') && names.includes('right');
  });
  if (binary) return 'tree';

  // prev/next fields make it a doubly linked list even while a node is half linked in.
  const doubly = nodes.every((node) => {
    const names = pointerNames(node);
    return names.includes('prev') && names.includes('next');
  });
  if (doubly && ids.every((id) => outDeg(id) <= 2)) return 'dlist';

  // Doubly linked next: every edge has an inverse edge through a different field.
  // (A short doubly linked list would otherwise also pass the singly-linked test below.)
  const all = ids.flatMap((id) => g.out.get(id)!);
  const inverse = all.filter((edge) => g.out.get(edge.to!)!.some((back) => back.to === edge.from && back.field !== edge.field));
  if (all.length && inverse.length === all.length && ids.every((id) => outDeg(id) <= 2)) return 'dlist';

  if (ids.every((id) => outDeg(id) <= 1 && inDeg(id) <= 1)) return 'list';

  const roots = ids.filter((id) => inDeg(id) === 0);
  if (roots.length === 1 && ids.every((id) => inDeg(id) <= 1) && acyclic(roots[0], g, ids.length)) return 'tree';
  return 'graph';
}

function acyclic(root: string, g: Graph, count: number): boolean {
  const seen = new Set<string>();
  const stack = [root];
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) return false;
    seen.add(id);
    g.out.get(id)!.forEach((edge) => stack.push(edge.to!));
  }
  return seen.size === count;
}

/* ------------------------------------------------------------ layouts (local coordinates, top-left of each box) */

type Local = Map<string, { x: number; y: number; style: NodeStyle; cellW: number }>;

/**
 * The chain that runs through every node of a row by its forward field, or [] while the row is
 * split (mid-reversal, mid-insert). A cycle starts at the node a variable holds.
 */
function fullChain(ids: string[], g: Graph, frame: TraceFrame, forwardField: string | null): string[] {
  const set = new Set(ids);
  const forward = (id: string) => g.out.get(id)!.filter((edge) => (!forwardField || edge.field === forwardField) && edge.to !== null && set.has(edge.to));
  const hasIncoming = new Set(ids.flatMap((id) => forward(id).map((edge) => edge.to!)));
  const starts = ids.filter((id) => !hasIncoming.has(id));
  const held = frame.stack_vars.find((variable) => set.has(variable.value))?.value;
  for (const start of starts.length ? starts : [held ?? ids[0]]) {
    const chain: string[] = [];
    for (let cursor: string | undefined = start; cursor && !chain.includes(cursor); cursor = forward(cursor)[0]?.to ?? undefined) chain.push(cursor);
    if (chain.length === ids.length) return chain;
  }
  return [];
}

/** The field a row follows: `next` when its nodes have one (doubly linked), else any pointer. */
function forwardFieldOf(ids: string[], g: Graph, doubly: boolean): string | null {
  if (!doubly) return null;
  const names = ids.flatMap((id) => pointerNames(g.nodes.get(id)!));
  return names.includes('next') ? 'next' : names[0] ?? null;
}

/** A row of linked nodes, left to right in the given (persisted) slot order. */
function layoutChain(order: string[], g: Graph): Local {
  const local: Local = new Map();
  let x = 0;
  for (const id of order) {
    const node = g.nodes.get(id)!;
    const style: NodeStyle = isArrayNode(node) ? 'cells' : 'struct';
    local.set(id, { x, y: 0, style, cellW: CELL_W });
    x += sizeOf(node, style).w + GAP_X;
  }
  return local;
}

/** A linked stack: the chain stands upright, the node `top` holds first. */
function layoutStackChain(ids: string[], g: Graph, frame: TraceFrame): Local {
  const set = new Set(ids);
  const hasIncoming = new Set(ids.flatMap((id) => g.out.get(id)!.map((edge) => edge.to!)));
  const held = frame.stack_vars.find((variable) => STACK_POINTERS.has(variable.name) && set.has(variable.value))?.value;
  const start = ids.find((id) => !hasIncoming.has(id)) ?? held ?? ids[0];
  const order: string[] = [];
  for (let cursor: string | undefined = start; cursor && set.has(cursor) && !order.includes(cursor); cursor = g.out.get(cursor)![0]?.to ?? undefined) {
    order.push(cursor);
  }
  ids.forEach((id) => { if (!order.includes(id)) order.push(id); });
  const local: Local = new Map();
  let y = 0;
  for (const id of order) {
    local.set(id, { x: 0, y, style: 'struct', cellW: CELL_W });
    y += sizeOf(g.nodes.get(id)!, 'struct').h + VERTICAL_GAP;
  }
  return local;
}

type Contour = { left: number[]; right: number[] };

/**
 * Reingold–Tilford for trees: each subtree is laid out independently, then siblings are
 * pushed apart just enough that their contours never overlap at any depth.
 * Binary nodes with one child reserve a full node-wide slot for the missing sibling, so the
 * lone child leans to its own side and filling that slot later moves no other node.
 */
function layoutTree(ids: string[], g: Graph, frame: TraceFrame, age: Map<string, number>, given?: string[]): Local {
  const members = new Set(ids);
  const byAge = (a: string, b: string) => (age.get(a) ?? 0) - (age.get(b) ?? 0) || a.localeCompare(b);
  const held = new Set(frame.stack_vars.map((variable) => variable.value));
  // Roots have no incoming pointer. Mid-rotation there may be two (or, for a moment of x <-> y,
  // none): then the node a variable holds, else the oldest, starts the drawing.
  const roots = given ? [...given] : ids.filter((id) => (g.indeg.get(id) ?? 0) === 0).sort(byAge);
  if (!roots.length) roots.push(ids.find((id) => held.has(id)) ?? [...ids].sort(byAge)[0]);
  const sep = TREE_SEP;
  const x = new Map<string, number>();
  const depth = new Map<string, number>();
  /** Children each node got in the drawing; a node reached twice is drawn once (first visit). */
  const drawn = new Map<string, (string | null)[]>();

  const pointerSlots = (id: string): (string | null)[] => {
    const node = g.nodes.get(id)!;
    const pointerFields = node.fields.filter((field) => field.pointer).map((field) => field.name);
    const target = (field: string) => g.out.get(id)!.find((edge) => edge.field === field)?.to ?? null;
    if (pointerFields.includes('left') || pointerFields.includes('right')) return [target('left'), target('right')];
    const kids = g.out.get(id)!.map((edge) => edge.to!);
    return pointerFields.length === 2 ? pointerFields.map(target) : kids;
  };

  const place = (id: string, level: number): Contour => {
    depth.set(id, level);
    if (!drawn.has(id)) drawn.set(id, []);
    const children = pointerSlots(id).map((child) => (child && members.has(child) && !drawn.has(child) ? child : null));
    // Claim the children before recursing, so a pointer back up (mid-rotation) is not followed.
    children.forEach((child) => { if (child) drawn.set(child, []); });
    drawn.set(id, children);
    const present = children.filter((child): child is string => Boolean(child));
    const own: Contour = { left: [-TREE_W / 2], right: [TREE_W / 2] };
    if (!present.length) { x.set(id, 0); return own; }

    // A binary node keeps both slots: an empty one is a node-wide placeholder (where its NULL stub
    // is drawn). Other nodes lay out only the children they have.
    const slots = children.length === 2 ? children : present;
    const shifts: number[] = [];
    let merged: Contour | null = null;
    for (const child of slots) {
      const contour: Contour = child ? place(child, level + 1) : { left: [-TREE_W / 2], right: [TREE_W / 2] };
      if (!merged) { shifts.push(0); merged = contour; continue; }
      let shift = -Infinity;
      for (let k = 0; k < Math.min(merged.right.length, contour.left.length); k += 1) {
        shift = Math.max(shift, merged.right[k] - contour.left[k] + sep);
      }
      shifts.push(shift);
      const next: Contour = { left: [...merged.left], right: [...merged.right] };
      contour.left.forEach((value, k) => { if (k >= next.left.length) next.left[k] = value + shift; });
      contour.right.forEach((value, k) => { next.right[k] = Math.max(next.right[k] ?? -Infinity, value + shift); });
      merged = next;
    }
    // Centre the parent over its slots (a lone binary child therefore leans to its own side).
    const centre = (shifts[0] + shifts[shifts.length - 1]) / 2;
    slots.forEach((child, i) => { if (child) shiftSubtree(child, shifts[i] - centre); });
    x.set(id, 0);
    return {
      left: [-TREE_W / 2, ...merged!.left.map((value) => value - centre)],
      right: [TREE_W / 2, ...merged!.right.map((value) => value - centre)],
    };
  };

  const shiftSubtree = (id: string, by: number) => {
    x.set(id, (x.get(id) ?? 0) + by);
    for (const child of drawn.get(id) ?? []) if (child) shiftSubtree(child, by);
  };

  // A forest (mid-rotation): trees side by side, in age order.
  let offset = 0;
  for (const root of [...roots, ...[...ids].sort(byAge)]) {
    if (drawn.has(root)) continue;
    const before = new Set(drawn.keys());
    place(root, 0);
    const tree = [...drawn.keys()].filter((id) => !before.has(id));
    const lo = Math.min(...tree.map((id) => x.get(id)!));
    const hi = Math.max(...tree.map((id) => x.get(id)!));
    tree.forEach((id) => x.set(id, x.get(id)! - lo + offset));
    offset += hi - lo + TREE_W + sep * 2;
  }
  const local: Local = new Map();
  const minX = Math.min(...[...x.values()]);
  x.forEach((value, id) => {
    local.set(id, { x: value - minX, y: (depth.get(id) ?? 0) * (TREE_H + LEVEL_GAP), style: 'tree', cellW: CELL_W });
  });
  return local;
}

/** An array whose cells start chains (adjacency lists, hash-table buckets). */
function layoutBuckets(ids: string[], g: Graph): Local {
  const array = ids.map((id) => g.nodes.get(id)!).find(isArrayNode)!;
  const column = STRUCT_W + 28;
  const local: Local = new Map([[array.id, { x: 0, y: 0, style: 'cells' as NodeStyle, cellW: column }]]);
  const arrayH = sizeOf(array, 'cells', column, g.fold.get(array.id)).h;
  array.fields.forEach((field, i) => {
    let cursor = g.out.get(array.id)!.find((edge) => edge.field === field.name)?.to ?? null;
    let y = arrayH + 34;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor) && !local.has(cursor)) {
      seen.add(cursor);
      local.set(cursor, { x: i * column + (column - STRUCT_W) / 2, y, style: 'struct', cellW: CELL_W });
      y += sizeOf(g.nodes.get(cursor)!, 'struct').h + 30;
      cursor = g.out.get(cursor)![0]?.to ?? null;
    }
  });
  // Nodes no cell reaches yet (a new entry before `table[b] = e`) wait to the right of the array.
  const arrayW = sizeOf(array, 'cells', column, g.fold.get(array.id)).w;
  let spareY = 0;
  ids.forEach((id) => {
    if (local.has(id)) return;
    local.set(id, { x: arrayW + 48, y: spareY, style: 'struct', cellW: CELL_W });
    spareY += sizeOf(g.nodes.get(id)!, 'struct').h + 30;
  });
  return local;
}

/**
 * In a force-directed graph: arrays as cells, the rest as cards. In Auto, binary-tree nodes stay
 * circles (one shape everywhere); the Graph view keeps every node a card with all its fields.
 */
const forceStyle = (node: FrameNode, circles: boolean): NodeStyle => (isArrayNode(node) ? 'cells' : circles && isBinaryNode(node) ? 'tree' : 'struct');

/** Room between a forest's array and the tops of its trees. */
const FOREST_GAP = 48;

/**
 * An array whose slots hold binary trees: the array on top, its trees side by side beneath it in
 * slot order. A tree is rooted at a node a slot holds that no other tree node points to, so a
 * merged tree (`top->left = a`) is drawn whole under its own slot.
 */
function layoutForest(ids: string[], g: Graph, frame: TraceFrame, age: Map<string, number>): Local {
  const array = ids.map((id) => g.nodes.get(id)!).find(isArrayNode)!;
  const trees = ids.filter((id) => id !== array.id);
  const child = new Set(trees.flatMap((id) => g.out.get(id)!.filter((edge) => edge.field === 'left' || edge.field === 'right').map((edge) => edge.to!)));
  const roots: string[] = [];
  array.fields.forEach((field) => {
    const to = g.out.get(array.id)!.find((edge) => edge.field === field.name)?.to;
    if (to && !child.has(to) && !roots.includes(to)) roots.push(to);
  });
  const local: Local = new Map([[array.id, { x: 0, y: 0, style: 'cells', cellW: CELL_W }]]);
  const top = sizeOf(array, 'cells', CELL_W, g.fold.get(array.id)).h + FOREST_GAP;
  layoutTree(trees, g, frame, age, roots).forEach((item, id) => local.set(id, { ...item, y: item.y + top }));
  return local;
}

/**
 * Deterministic Fruchterman–Reingold. Starts from the previous frame's positions when the
 * node existed (so the picture is stable), otherwise from a circle ordered by age.
 */
function layoutForce(ids: string[], g: Graph, previous: Map<string, Pt>, age: Map<string, number>, circles: boolean): Local {
  const n = ids.length;
  const size = (id: string) => {
    const node = g.nodes.get(id)!;
    return sizeOf(node, forceStyle(node, circles), CELL_W, g.fold.get(id));
  };
  const k = 230;
  const pos = new Map<string, Pt>();
  const ordered = [...ids].sort((a, b) => (age.get(a) ?? 0) - (age.get(b) ?? 0) || a.localeCompare(b));
  ordered.forEach((id, i) => {
    const prev = previous.get(id);
    if (prev) pos.set(id, { ...prev });
    else {
      const angle = (2 * Math.PI * i) / Math.max(1, n);
      pos.set(id, { x: Math.cos(angle) * k * Math.sqrt(n), y: Math.sin(angle) * k * Math.sqrt(n) * 0.6 });
    }
  });
  const links = ids.flatMap((id) => g.out.get(id)!.map((edge) => [id, edge.to!] as const)).filter(([a, b]) => a !== b);
  const iterations = previous.size ? 120 : 260;
  for (let it = 0; it < iterations; it += 1) {
    const temperature = k * 0.6 * (1 - it / iterations) + 2;
    const disp = new Map(ordered.map((id) => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const a = pos.get(ordered[i])!;
        const b = pos.get(ordered[j])!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        if (dx === 0 && dy === 0) { dx = 0.01 * (j - i); dy = 0.01; }
        const d = Math.max(1, Math.hypot(dx, dy));
        const force = (k * k) / d;
        disp.get(ordered[i])!.x += (dx / d) * force;
        disp.get(ordered[i])!.y += (dy / d) * force;
        disp.get(ordered[j])!.x -= (dx / d) * force;
        disp.get(ordered[j])!.y -= (dy / d) * force;
      }
    }
    for (const [a, b] of links) {
      const pa = pos.get(a)!;
      const pb = pos.get(b)!;
      const dx = pa.x - pb.x;
      const dy = pa.y - pb.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const force = (d * d) / k;
      disp.get(a)!.x -= (dx / d) * force;
      disp.get(a)!.y -= (dy / d) * force;
      disp.get(b)!.x += (dx / d) * force;
      disp.get(b)!.y += (dy / d) * force;
    }
    for (const id of ordered) {
      const d = disp.get(id)!;
      const len = Math.max(1, Math.hypot(d.x, d.y));
      const p = pos.get(id)!;
      p.x += (d.x / len) * Math.min(len, temperature);
      p.y += (d.y / len) * Math.min(len, temperature);
    }
  }
  // Boxes are wide: separate any pair whose rectangles still overlap.
  for (let pass = 0; pass < 30; pass += 1) {
    let moved = false;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const a = pos.get(ordered[i])!;
        const b = pos.get(ordered[j])!;
        const sa = size(ordered[i]);
        const sb = size(ordered[j]);
        const overlapX = (sa.w + sb.w) / 2 + 24 - Math.abs(a.x - b.x);
        const overlapY = (sa.h + sb.h) / 2 + 24 - Math.abs(a.y - b.y);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapX < overlapY) {
            const push = (overlapX / 2) * (a.x <= b.x ? -1 : 1);
            a.x += push; b.x -= push;
          } else {
            const push = (overlapY / 2) * (a.y <= b.y ? -1 : 1);
            a.y += push; b.y -= push;
          }
        }
      }
    }
    if (!moved) break;
  }
  const local: Local = new Map();
  const minX = Math.min(...ordered.map((id) => pos.get(id)!.x - size(id).w / 2));
  const minY = Math.min(...ordered.map((id) => pos.get(id)!.y - size(id).h / 2));
  ordered.forEach((id) => {
    const p = pos.get(id)!;
    const node = g.nodes.get(id)!;
    const style = forceStyle(node, circles);
    local.set(id, { x: Math.round(p.x - size(id).w / 2 - minX), y: Math.round(p.y - size(id).h / 2 - minY), style, cellW: CELL_W });
  });
  return local;
}

/**
 * True when every step holds only heap linked lists (plus lone heap nodes waiting to be
 * linked). Those traces get the three-beat list stage; anything else stays universal.
 */
export function isPureListTrace(frames: TraceFrame[], scenes: Scene[]): boolean {
  let sawList = false;
  for (let i = 0; i < scenes.length; i += 1) {
    const heap = new Set(frames[i].nodes.filter((node) => node.region === 'heap').map((node) => node.id));
    for (const structure of scenes[i].structures) {
      if (!structure.ids.every((id) => heap.has(id))) return false;
      if (structure.kind === 'list') sawList = true;
      else if (structure.kind !== 'struct') return false;
    }
  }
  return sawList;
}

/* ------------------------------------------------------------ list rows that survive rewiring */

type Piece = { ids: string[]; kind: StructureKind };
type Row = Piece & { order?: string[] };
/** Which row each list node belongs to, and each row's slot order, carried from frame to frame. */
type RowState = { group: Map<string, number>; order: Map<number, string[]>; doubly: Set<number>; next: number };

const CHAIN_KINDS: ReadonlySet<StructureKind> = new Set(['list', 'dlist']);

/**
 * A linked list mid-reversal or mid-insert splits into pieces (`prev`'s part, `curr`'s part, an
 * unlinked node). Pieces of a list that was once whole stay one row: each node keeps its slot, and
 * the row snaps to list order only once a single chain reaches every node again (`persistOrder`,
 * the same rule as the list stage). Nodes that join a tree, graph or stack leave their row.
 */
function groupRows(pieces: Piece[], g: Graph, frame: TraceFrame, rows: RowState, age: Map<string, number>): Row[] {
  // 0. Mid-insert (`n->next = curr` before `prev->next = n`) two pointers meet at one node. That
  //    Y shape is not a list to `classify`, but every node still has one next: keep it in its row.
  for (const piece of pieces) {
    if (piece.kind === 'graph' && piece.ids.some((id) => rows.group.has(id)) && piece.ids.every((id) => g.out.get(id)!.length <= 1)) {
      piece.kind = 'list';
    }
  }
  // 1. A whole list (or a list that has just been joined to another) unites its rows.
  for (const piece of pieces) {
    if (!CHAIN_KINDS.has(piece.kind)) continue;
    const found = [...new Set(piece.ids.map((id) => rows.group.get(id)).filter((id): id is number => id !== undefined))].sort((a, b) => a - b);
    const target = found[0] ?? rows.next++;
    const doubly = piece.kind === 'dlist' || found.some((id) => rows.doubly.has(id));
    rows.group.forEach((value, id) => { if (found.includes(value)) rows.group.set(id, target); });
    piece.ids.forEach((id) => rows.group.set(id, target));
    found.slice(1).forEach((id) => { rows.order.delete(id); rows.doubly.delete(id); });
    if (doubly) rows.doubly.add(target);
  }
  // 2. Pieces that are list-shaped (or a lone node unlinked from one) gather by row.
  const members = new Map<number, Piece[]>();
  const owner = new Map<Piece, number>();
  for (const piece of pieces) {
    const lone = piece.kind === 'struct' && piece.ids.length === 1;
    const rowId = rows.group.get(piece.ids[0]);
    if ((CHAIN_KINDS.has(piece.kind) || lone) && rowId !== undefined) {
      owner.set(piece, rowId);
      members.set(rowId, [...(members.get(rowId) ?? []), piece]);
    } else {
      piece.ids.forEach((id) => rows.group.delete(id));
    }
  }
  // 3. One row per group, placed where its first piece was.
  const out: Row[] = [];
  const done = new Set<number>();
  for (const piece of pieces) {
    const rowId = owner.get(piece);
    if (rowId === undefined) { out.push(piece); continue; }
    if (done.has(rowId)) continue;
    done.add(rowId);
    const parts = members.get(rowId)!;
    const ids = parts.flatMap((part) => part.ids).sort((a, b) => (age.get(a) ?? 0) - (age.get(b) ?? 0) || a.localeCompare(b));
    // A row down to one node is just that node.
    if (ids.length === 1 && parts[0].kind === 'struct') { rows.order.set(rowId, ids); out.push(parts[0]); continue; }
    const doubly = rows.doubly.has(rowId);
    const order = persistOrder(rows.order.get(rowId) ?? [], ids, fullChain(ids, g, frame, forwardFieldOf(ids, g, doubly)));
    rows.order.set(rowId, order);
    out.push({ ids, kind: doubly ? 'dlist' : 'list', order });
  }
  return out;
}

/* ------------------------------------------------------------ the fold */

/**
 * Array slots that point at a binary-tree node only as a reference (`from|field` keys): the node
 * has a tree parent, or an older array already holds it (`leaves[i]` beside `mh->array`). The arrow
 * is drawn, but it does not merge the array with that tree, so each array keeps its own trees.
 */
function referenceEdges(frame: TraceFrame, nodes: Map<string, FrameNode>, age: Map<string, number>): Set<string> {
  const refs = new Set<string>();
  const parented = new Set(frame.edges
    .filter((edge) => edge.to && (edge.field === 'left' || edge.field === 'right') && nodes.has(edge.from) && isBinaryNode(nodes.get(edge.from)!))
    .map((edge) => edge.to!));
  const holder = new Map<string, string>();
  const slots = frame.edges
    .filter((edge) => {
      const from = nodes.get(edge.from);
      const to = edge.to ? nodes.get(edge.to) : undefined;
      return from && to && isArrayNode(from) && isBinaryNode(to) && !isDeadCell(from, from.fields.findIndex((field) => field.name === edge.field));
    })
    .sort((a, b) => (age.get(a.from) ?? 0) - (age.get(b.from) ?? 0) || a.from.localeCompare(b.from));
  for (const edge of slots) {
    const key = `${edge.from}|${edge.field}`;
    const first = holder.get(edge.to!);
    if (parented.has(edge.to!) || (first && first !== edge.from)) refs.add(key);
    else holder.set(edge.to!, edge.from);
  }
  return refs;
}

/** Room between an array's header struct and the array. */
const HEADER_GAP = 30;

/** Put `header` (the struct that owns `array`) right above the array, moving the rest down. */
function withHeader(local: Local, header: string, array: string, g: Graph): Local {
  const drop = sizeOf(g.nodes.get(header)!, 'struct').h + HEADER_GAP;
  const out: Local = new Map([[header, { x: local.get(array)?.x ?? 0, y: 0, style: 'struct', cellW: CELL_W }]]);
  local.forEach((item, id) => out.set(id, { ...item, y: item.y + drop }));
  return out;
}

export type SceneOptions = {
  /** Arrays (by id) the learner unfolded: all their cells are drawn. */
  expanded?: ReadonlySet<string>;
};

export function buildScenes(frames: TraceFrame[], mode: ViewMode, options: SceneOptions = {}): Scene[] {
  const age = new Map<string, number>();
  let counter = 0;
  let previousLocal = new Map<string, Pt>();
  const hints: Hints = { stackArrays: new Set(), queueArrays: new Set(), stackNodes: new Set() };
  const lastTop = new Map<string, number>();
  const lastAction = new Map<string, { verb: 'push' | 'pop'; at: number; step: number }>();
  const rows: RowState = { group: new Map(), order: new Map(), doubly: new Set(), next: 0 };
  // Arrays that are a stack or queue at any step never fold (they draw every cell from the start).
  const neverFold = new Set(frames.flatMap((frame) => frame.cursors
    .filter((cursor) => STACK_CURSORS.has(cursor.name) || QUEUE_CURSORS.has(cursor.name)).map((cursor) => cursor.array)));

  // Stacks and queues fold only the cells above the highest one the trace ever reaches (by a cursor,
  // or by holding a value), so the fold is the same at every step and the stack never changes height.
  const reached = new Map<string, { n: number; highest: number }>();
  frames.forEach((frame) => frame.nodes.forEach((node) => {
    if (!neverFold.has(node.id)) return;
    const seen = reached.get(node.id) ?? { n: node.fields.length, highest: -1 };
    node.fields.forEach((field, i) => {
      if (field.value !== '?' && !isZeroValue(field.value)) seen.highest = Math.max(seen.highest, i);
    });
    frame.cursors.forEach((cursor) => {
      if (cursor.array === node.id) seen.highest = Math.max(seen.highest, cursor.index);
    });
    reached.set(node.id, seen);
  }));
  const staticFold = new Map<string, number>();
  reached.forEach(({ n, highest }, id) => {
    if (n - (highest + 1) >= FOLD_MIN) staticFold.set(id, highest + 1);
  });

  /** Where `node` folds in `frame` (cursors keep their cells in view). */
  const foldIn = (frame: TraceFrame, node: FrameNode) => foldStart(node, Math.max(-1, ...frame.cursors
    .filter((cursor) => cursor.array === node.id && cursor.index < node.fields.length).map((cursor) => cursor.index)));

  const laid = frames.map((frame, frameIndex): Laid => {
    frame.nodes.forEach((node) => { if (!age.has(node.id)) age.set(node.id, counter++); });
    for (const cursor of frame.cursors) {
      if (STACK_CURSORS.has(cursor.name)) {
        hints.stackArrays.add(cursor.array);
        const before = lastTop.get(cursor.array);
        if (before !== undefined && before !== cursor.index) {
          lastAction.set(cursor.array, cursor.index > before
            ? { verb: 'push', at: cursor.index, step: frame.step }
            : { verb: 'pop', at: before, step: frame.step });
        }
        lastTop.set(cursor.array, cursor.index);
      }
      if (QUEUE_CURSORS.has(cursor.name)) hints.queueArrays.add(cursor.array);
    }
    // The rows of a 2D array are drawn inside its grid, not as arrays of their own.
    const matrixRows = new Set(frame.nodes.filter(isMatrixNode).flatMap((matrix) => matrix.fields.map((_, i) => `${matrix.label ?? matrix.id}.[${i}]`)));
    // Classify on live blocks only: arrows into freed blocks are dangling, not structure.
    const kept = frame.nodes.filter((node) => !node.freed && !(node.label && matrixRows.has(node.label)));
    // A struct that owns a stack/queue buffer (`q->arr` beside `q->front`, `q->rear`) is drawn next to
    // it: the buffer keeps its stack/queue look instead of the pair becoming a force-directed graph.
    // The pointer arrow is still drawn; it just does not merge the two into one structure.
    const owned = new Set([...hints.stackArrays, ...hints.queueArrays]);
    const keptById = new Map(kept.map((node) => [node.id, node]));
    // A struct whose only pointer is to one heap array (`mh->array`) is that array's header: it is
    // drawn right above the array instead of merging with it (and what hangs off it) into a graph.
    const ownerOf = new Map<string, string>();
    if (mode !== 'graph') {
      kept.forEach((node) => {
        if (isArrayNode(node)) return;
        const out = frame.edges.filter((edge) => edge.from === node.id && edge.to);
        const target = out.length === 1 ? keptById.get(out[0].to!) : undefined;
        if (!target || !isArrayNode(target) || isMatrixNode(target) || target.region !== 'heap' || owned.has(target.id)) return;
        ownerOf.set(target.id, node.id);
      });
    }
    const references = mode === 'graph' ? new Set<string>() : referenceEdges(frame, keptById, age);
    const live = {
      ...frame,
      nodes: kept,
      edges: frame.edges.filter((edge) => {
        const from = keptById.get(edge.from);
        if (from && isArrayNode(from) && isDeadCell(from, from.fields.findIndex((field) => field.name === edge.field))) return false;
        if (edge.to && ownerOf.get(edge.to) === edge.from) return false;
        if (references.has(`${edge.from}|${edge.field}`)) return false;
        return !(edge.to && owned.has(edge.to) && from && !isArrayNode(from));
      }),
    };
    // Plain arrays fold their trailing unused cells; stacks and queues the cells they never reach;
    // matrices draw every cell.
    const fold = new Map<string, number>();
    const upcoming = frames[frameIndex + 1];
    kept.forEach((node) => {
      if (!isArrayNode(node) || isMatrixNode(node) || options.expanded?.has(node.id)) return;
      if (neverFold.has(node.id)) {
        const fixed = staticFold.get(node.id);
        if (fixed !== undefined) fold.set(node.id, fixed);
        return;
      }
      const from = foldIn(frame, node);
      if (from === undefined) return;
      // A fold gone by the next step (`int a[6] = {...}` right after its declaration) would only
      // flash a chip for one step: draw the cells instead.
      const later = upcoming?.nodes.find((item) => item.id === node.id);
      if (later && !later.freed && foldIn(upcoming, later) === undefined) return;
      fold.set(node.id, from);
    });
    const g = graphOf(live, fold);
    const nextLocal = new Map<string, Pt>();
    const pieces = components(live, age).map((ids): Piece => {
      let kind: StructureKind = mode === 'graph' && ids.length > 1 ? 'graph' : classify(ids, g, hints);
      // A list hanging from `top` (or one that ever did) is a linked stack.
      if (kind === 'list' && (ids.some((id) => hints.stackNodes.has(id))
        || frame.stack_vars.some((variable) => STACK_POINTERS.has(variable.name) && ids.includes(variable.value)))) {
        kind = 'stack';
        ids.forEach((id) => hints.stackNodes.add(id));
      }
      return { ids, kind };
    });
    // Headers join their array's structure (their own one-node structure goes away).
    const grouped = groupRows(pieces, g, frame, rows, age);
    const headerOf = new Map<Row, string>();
    const absorbed = new Set<Row>();
    grouped.forEach((row) => {
      for (const id of row.ids) {
        const header = ownerOf.get(id);
        const alone = header ? grouped.find((other) => other !== row && other.ids.length === 1 && other.ids[0] === header) : undefined;
        if (header && alone) { headerOf.set(row, header); absorbed.add(alone); }
      }
    });
    const laidRows = grouped.filter((row) => !absorbed.has(row)).map((row): LaidRow => {
      const { kind, order } = row;
      const header = headerOf.get(row);
      const ids = header ? [header, ...row.ids] : row.ids;
      const single = (style: NodeStyle): Local => new Map([[row.ids[0], { x: 0, y: 0, style, cellW: CELL_W }]]);
      let local: Local;
      if (kind === 'stack') local = row.ids.length === 1 && isArrayNode(g.nodes.get(row.ids[0])!) ? single('stack') : layoutStackChain(row.ids, g, frame);
      else if (kind === 'matrix') local = single('matrix');
      else if (kind === 'tree') local = layoutTree(row.ids, g, frame, age);
      else if (kind === 'buckets') local = layoutBuckets(row.ids, g);
      else if (kind === 'forest') local = layoutForest(row.ids, g, frame, age);
      else if (kind === 'graph') local = layoutForce(row.ids, g, previousLocal, age, mode !== 'graph');
      else local = layoutChain(order ?? row.ids, g);
      if (header) local = withHeader(local, header, row.ids.find((id) => ownerOf.get(id) === header)!, g);

      let w = 0;
      let h = 0;
      const boxes: Box[] = [];
      local.forEach((item, id) => {
        const node = g.nodes.get(id)!;
        const fold = item.style === 'cells' || item.style === 'stack' ? g.fold.get(id) : undefined;
        const size = sizeOf(node, item.style, item.cellW, fold);
        w = Math.max(w, item.x + size.w);
        h = Math.max(h, item.y + size.h);
        const box: Box = {
          id,
          x: item.x,
          y: item.y,
          w: size.w,
          h: size.h,
          style: item.style,
          cellW: item.cellW,
          kind,
          structure: -1,
          ...(node.dimmed ? { dimmed: true } : {}),
          ...(fold !== undefined ? { fold } : {}),
          ...(item.style === 'stack' && options.expanded?.has(id) && staticFold.has(id) ? { refold: true } : {}),
        };
        if (item.style === 'stack') {
          box.top = lastTop.get(id) ?? node.fields.length - 1;
          const action = lastAction.get(id);
          if (action) box.action = { verb: action.verb, at: action.at, fresh: action.step === frame.step };
        }
        boxes.push(box);
        nextLocal.set(id, { x: item.x + size.w / 2, y: item.y + size.h / 2 });
      });
      return { kind, ids, boxes, w, h };
    });
    previousLocal = nextLocal;
    return { frame, rows: laidRows };
  });

  // Second pass: where each structure goes. With areas (Auto view, several roles in the trace) the
  // inputs strip, the main area and the detached tray each keep their place for the whole trace.
  const plan = mode === 'auto' ? planAreas(laid, age) : null;
  let previousScene: Scene | null = null;
  return laid.map(({ frame, rows: laidRows }, k) => {
    const boxes = new Map<string, Box>();
    const structures: Structure[] = [];
    const spots = new Map<number, { x: number; y: number; area?: StageArea }>();
    let end: { x: number; y: number };
    let tray: number | undefined;
    if (!plan) {
      end = packRows(laidRows.map((row, i) => [row, i] as const), 0, (i, x, y) => spots.set(i, { x, y }));
    } else {
      const roles = plan.roles[k];
      laidRows.forEach((row, i) => { if (roles[i] === 'input') spots.set(i, { x: plan.inputX.get(row.ids[0])!, y: 0, area: 'input' }); });
      plan.mainAt[k].forEach((spot, i) => spots.set(i, { ...spot, area: 'main' }));
      end = { x: Math.max(0, ...[...plan.mainAt[k]].map(([i, spot]) => spot.x + laidRows[i].w + STRUCTURE_GAP)), y: plan.mainAt[k].size ? Math.min(...[...plan.mainAt[k].values()].map((spot) => spot.y)) : 0 };
      plan.trayAt[k].forEach((spot, i) => spots.set(i, { x: spot.x, y: plan.trayY[k] + spot.dy, area: 'tray' }));
      if (plan.trayAt[k].size) tray = plan.trayY[k];
    }
    laidRows.forEach((row, i) => {
      const spot = spots.get(i)!;
      const structure = structures.length;
      row.boxes.forEach((box) => boxes.set(box.id, { ...box, x: box.x + spot.x, y: box.y + spot.y, structure }));
      structures.push({ kind: row.kind, ids: row.ids, x: spot.x, y: spot.y, w: row.w, h: row.h, ...(spot.area ? { area: spot.area } : {}) });
    });

    // Freed blocks stay where they were (drawn as ghosts), so a dangling pointer still has a target.
    let cursorX = end.x;
    frame.nodes.filter((node) => node.freed).forEach((node) => {
      const old = previousScene?.boxes.get(node.id);
      const size = sizeOf(node, old?.style ?? 'struct', old?.cellW, old?.fold);
      boxes.set(node.id, old ? { ...old, w: size.w, h: size.h, ...(node.dimmed ? { dimmed: true } : { dimmed: undefined }) } : {
        id: node.id, x: cursorX, y: end.y, w: size.w, h: size.h, style: 'struct', cellW: CELL_W, kind: 'struct', structure: -1, ...(node.dimmed ? { dimmed: true } : {}),
      });
      if (!old) cursorX += size.w + GAP_X;
    });

    let width = 0;
    let height = 0;
    boxes.forEach((box) => { width = Math.max(width, box.x + box.w); height = Math.max(height, box.y + box.h); });
    // With areas the stage only grows, so the camera does not zoom in and out as pieces come and go.
    if (plan && previousScene) {
      width = Math.max(width, previousScene.width);
      height = Math.max(height, previousScene.height);
    }
    const lanes = assignLanes(frame, boxes);
    const scene: Scene = { boxes, structures, width, height, lanes, top: arcTop(frame, boxes, lanes), ...(tray !== undefined ? { tray } : {}) };
    previousScene = scene;
    return scene;
  });
}

/* ------------------------------------------------------------ stage areas */

/** One structure of one step, laid out at its own origin (the second pass places it). */
type LaidRow = { kind: StructureKind; ids: string[]; boxes: Box[]; w: number; h: number };
type Laid = { frame: TraceFrame; rows: LaidRow[] };

/** Left to right, wrapping past ROW_LIMIT. Returns where the next structure would go. */
function packRows(rows: (readonly [LaidRow, number])[], top: number, place: (index: number, x: number, y: number) => void): { x: number; y: number; bottom: number } {
  let x = 0;
  let y = top;
  let rowH = 0;
  let bottom = top;
  for (const [row, index] of rows) {
    if (x > 0 && x + row.w > ROW_LIMIT) {
      x = 0;
      y += rowH + STRUCTURE_GAP;
      rowH = 0;
    }
    place(index, x, y);
    x += row.w + STRUCTURE_GAP;
    rowH = Math.max(rowH, row.h);
    bottom = Math.max(bottom, y + row.h);
  }
  return { x, y, bottom };
}

type AreaPlan = {
  /** Each step's structures (in `Laid.rows` order): which area they go in. */
  roles: StageArea[][];
  /** Input arrays: their fixed x in the strip. */
  inputX: Map<string, number>;
  /** Main structures (by index into `Laid.rows`): their slot, fixed while the structure lives. */
  mainAt: Map<number, { x: number; y: number }>[];
  /** Top of the tray at each step. */
  trayY: number[];
  /** Tray structures (by index into `Laid.rows`): their fixed x and offset below the tray top. */
  trayAt: Map<number, { x: number; dy: number }>[];
};

/**
 * Areas by role, from the whole trace:
 * - inputs: stack/global arrays of values that never change once written (`int keys[]`, `freq[]`),
 *   in a strip on top, each at a fixed x;
 * - main: the structure holding the oldest live block (the tree, the heap, the table) and any other
 *   long-lived structure, packed below the strip;
 * - tray: heap pieces cut off from the main structure that are part of it at some other step
 *   (a node `extractMin` took out, a new node not linked in yet), below the tallest the main area
 *   has been so far, so the main structure never moves because a piece came or went.
 * A trace with neither inputs beside something else nor detached pieces keeps the plain packing.
 */
function planAreas(laid: Laid[], age: Map<string, number>): AreaPlan | null {
  // 1. Inputs: arrays of plain values, alone in their structure at every step, never changed once full.
  const bad = new Set<string>();
  const seen = new Set<string>();
  const full = new Map<string, string>();
  for (const { frame, rows } of laid) {
    const rowOf = new Map<string, LaidRow>();
    rows.forEach((row) => row.ids.forEach((id) => rowOf.set(id, row)));
    for (const node of frame.nodes) {
      if (!isArrayNode(node)) continue;
      const row = rowOf.get(node.id);
      if (node.region === 'heap' || node.freed || isMatrixNode(node) || node.fields.some((field) => field.pointer)
        || !row || row.ids.length !== 1 || row.kind !== 'array') {
        bad.add(node.id);
        continue;
      }
      seen.add(node.id);
      const values = node.fields.map((field) => field.value).join('\u0000');
      const before = full.get(node.id);
      if (before !== undefined && before !== values) bad.add(node.id);
      if (node.fields.every((field) => field.value !== '?')) full.set(node.id, values);
    }
  }
  const inputs = new Set([...seen].filter((id) => !bad.has(id)));
  const isInput = (row: LaidRow) => row.ids.length === 1 && inputs.has(row.ids[0]);
  const rank = (id: string) => age.get(id) ?? Number.MAX_SAFE_INTEGER;

  // 2. The main structure of each step holds its oldest live block; pieces of it seen apart go to the tray.
  const anchors = laid.map(({ rows }) => {
    let best: LaidRow | undefined;
    let oldest = Number.MAX_SAFE_INTEGER;
    rows.forEach((row) => {
      if (isInput(row)) return;
      row.ids.forEach((id) => { if (rank(id) < oldest) { oldest = rank(id); best = row; } });
    });
    return best;
  });
  const joined = new Set(anchors.flatMap((row) => row?.ids ?? []));
  let anyTray = false;
  let anyMain = false;
  const roles = laid.map(({ frame, rows }, k) => {
    const heap = new Set(frame.nodes.filter((node) => node.region === 'heap').map((node) => node.id));
    return rows.map((row): StageArea => {
      if (isInput(row)) return 'input';
      anyMain = true;
      if (row !== anchors[k] && !ARRAY_KINDS.has(row.kind) && row.ids.every((id) => heap.has(id)) && row.ids.some((id) => joined.has(id))) {
        anyTray = true;
        return 'tray';
      }
      return 'main';
    });
  });
  if (!anyMain || (!anyTray && !inputs.size)) return null;

  // 3. Fixed strip slots (widest each input gets), the main area under the strip, the tray under main.
  const inputW = new Map<string, number>();
  let stripH = 0;
  laid.forEach(({ rows }) => rows.filter(isInput).forEach((row) => {
    inputW.set(row.ids[0], Math.max(inputW.get(row.ids[0]) ?? 0, row.w));
    stripH = Math.max(stripH, row.h);
  }));
  const inputX = new Map<string, number>();
  let x = 0;
  [...inputW.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).forEach((id) => {
    inputX.set(id, x);
    x += inputW.get(id)! + STRUCTURE_GAP;
  });
  const mainY = stripH ? stripH + STRUCTURE_GAP : 0;
  // Main structures get a slot for their whole life (keyed by their oldest block), so one growing
  // never pushes another: in first-appearance order, the leftmost free x in the first band where it
  // fits under ROW_LIMIT, sharing room only with structures that never live at the same time.
  const keyOf = (row: LaidRow) => row.ids.reduce((best, id) => (rank(id) < rank(best) || (rank(id) === rank(best) && id < best) ? id : best));
  const main = allocateSlots(laid, roles, 'main', keyOf, rank);
  const mainAt = laid.map(({ rows }, k) => new Map(rows.flatMap((row, i) => {
    if (roles[k][i] !== 'main') return [];
    const slot = main.slots.get(keyOf(row))!;
    return [[i, { x: slot.x, y: mainY + main.bandY[slot.band] }] as const];
  })));
  // The tray sits under the lowest the main area has reached so far (it moves only on a new record).
  let lowest = mainY;
  const trayY = laid.map(({ rows }, k) => {
    mainAt[k].forEach((spot, i) => { lowest = Math.max(lowest, spot.y + rows[i].h); });
    return lowest + STRUCTURE_GAP;
  });
  // Tray pieces get a slot for their whole life too (widest they get), so a piece growing or a
  // neighbour leaving never slides the others sideways.
  const tray = allocateSlots(laid, roles, 'tray', keyOf, rank);
  const trayAt = laid.map(({ rows }, k) => new Map(rows.flatMap((row, i) => {
    if (roles[k][i] !== 'tray') return [];
    const slot = tray.slots.get(keyOf(row))!;
    return [[i, { x: slot.x, dy: tray.bandY[slot.band] }] as const];
  })));
  return { roles, inputX, mainAt, trayY, trayAt };
}

type Slot = { x: number; band: number; w: number; first: number; last: number };

/**
 * Fixed slots for the structures of one area, each keyed by its oldest block, for its whole life:
 * in first-appearance order, the leftmost free x in the first band where it fits under ROW_LIMIT,
 * sharing room only with structures that never live at the same time. Band offsets start at 0.
 */
function allocateSlots(laid: Laid[], roles: StageArea[][], area: StageArea, keyOf: (row: LaidRow) => string, rank: (id: string) => number): { slots: Map<string, Slot>; bandY: number[] } {
  const life = new Map<string, { first: number; last: number; w: number; h: number }>();
  laid.forEach(({ rows }, k) => rows.forEach((row, i) => {
    if (roles[k][i] !== area) return;
    const key = keyOf(row);
    const item = life.get(key) ?? { first: k, last: k, w: 0, h: 0 };
    life.set(key, { first: item.first, last: k, w: Math.max(item.w, row.w), h: Math.max(item.h, row.h) });
  }));
  const slots = new Map<string, Slot>();
  const bandH: number[] = [];
  [...life.entries()].sort((a, b) => a[1].first - b[1].first || rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0])).forEach(([key, item]) => {
    for (let band = 0; ; band += 1) {
      const others = [...slots.values()].filter((slot) => slot.band === band && slot.first <= item.last && item.first <= slot.last);
      const fits = (x: number) => others.every((slot) => x + item.w + STRUCTURE_GAP <= slot.x || slot.x + slot.w + STRUCTURE_GAP <= x);
      const x = [0, ...others.map((slot) => slot.x + slot.w + STRUCTURE_GAP)].sort((a, b) => a - b).find(fits)!;
      if (x === 0 || x + item.w <= ROW_LIMIT) {
        slots.set(key, { x, band, w: item.w, first: item.first, last: item.last });
        bandH[band] = Math.max(bandH[band] ?? 0, item.h);
        return;
      }
    }
  });
  const bandY: number[] = [];
  bandH.forEach((_, band) => { bandY[band] = band === 0 ? 0 : bandY[band - 1] + bandH[band - 1] + STRUCTURE_GAP; });
  return { slots, bandY };
}
