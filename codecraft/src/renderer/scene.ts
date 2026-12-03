/**
 * Universal layout engine.
 *
 * Every frame is split into connected structures (nodes linked by pointers).
 * Each structure is classified and laid out with its own algorithm:
 *   array   -> contiguous cells            list / dlist -> a chain (prev arrows dip under)
 *   tree    -> Reingold–Tilford            buckets      -> chains hanging under array cells
 *   graph   -> deterministic force-directed (warm-started from the previous frame)
 * Structures are then packed left to right in order of first appearance.
 *
 * `buildScenes` folds over the whole trace, so the picture at step k never depends
 * on how the learner got there (forward, backward or scrubbing).
 */
import type { FrameEdge, FrameNode, TraceFrame } from '@/lib/trace';
import type { ViewMode } from '@/lib/types';
import {
  CELL_W, GAP_X, LEVEL_GAP, STRUCT_W, TREE_H, TREE_W, isArrayNode, isMatrixNode, sizeOf, type NodeStyle, type Pt,
} from './geometry';

export type StructureKind =
  | 'array' | 'stack' | 'queue' | 'matrix' | 'struct' | 'list' | 'dlist' | 'tree' | 'buckets' | 'graph';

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
};

export type Structure = { kind: StructureKind; ids: string[]; x: number; y: number; w: number; h: number };

export type Scene = {
  boxes: Map<string, Box>;
  structures: Structure[];
  width: number;
  height: number;
};

const STRUCTURE_GAP = 96;
const ROW_LIMIT = 1500;

/* ------------------------------------------------------------ graph helpers */

type Graph = {
  nodes: Map<string, FrameNode>;
  out: Map<string, FrameEdge[]>;
  indeg: Map<string, number>;
};

function graphOf(frame: TraceFrame): Graph {
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  const out = new Map<string, FrameEdge[]>();
  const indeg = new Map<string, number>();
  frame.nodes.forEach((node) => { out.set(node.id, []); indeg.set(node.id, 0); });
  for (const edge of frame.edges) {
    if (!edge.to || !nodes.has(edge.from) || !nodes.has(edge.to)) continue;
    out.get(edge.from)!.push(edge);
    indeg.set(edge.to, (indeg.get(edge.to) ?? 0) + 1);
  }
  return { nodes, out, indeg };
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

function layoutChain(ids: string[], g: Graph, frame: TraceFrame, forwardField: string | null): Local {
  const set = new Set(ids);
  const pointedByVar = frame.stack_vars.filter((v) => set.has(v.value)).map((v) => v.value);
  const forward = (id: string) => g.out.get(id)!.filter((edge) => !forwardField || edge.field === forwardField);
  const hasIncoming = new Set(ids.flatMap((id) => forward(id).map((edge) => edge.to!)));
  const start = ids.find((id) => !hasIncoming.has(id)) ?? pointedByVar[0] ?? ids[0];
  const order: string[] = [];
  for (let cursor: string | undefined = start; cursor && set.has(cursor) && !order.includes(cursor); cursor = forward(cursor)[0]?.to ?? undefined) {
    order.push(cursor);
  }
  ids.forEach((id) => { if (!order.includes(id)) order.push(id); });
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
 * pushed apart just enough that their contours never overlap at any depth. Binary trees
 * keep the side of a lone child (a single left child still leans left).
 */
function layoutTree(ids: string[], g: Graph, frame: TraceFrame, age: Map<string, number>): Local {
  const members = new Set(ids);
  const byAge = (a: string, b: string) => (age.get(a) ?? 0) - (age.get(b) ?? 0) || a.localeCompare(b);
  const held = new Set(frame.stack_vars.map((variable) => variable.value));
  // Roots have no incoming pointer. Mid-rotation there may be two (or, for a moment of x <-> y,
  // none): then the node a variable holds, else the oldest, starts the drawing.
  const roots = ids.filter((id) => (g.indeg.get(id) ?? 0) === 0).sort(byAge);
  if (!roots.length) roots.push(ids.find((id) => held.has(id)) ?? [...ids].sort(byAge)[0]);
  const sep = 22;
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

    const shifts: number[] = [];
    let merged: Contour | null = null;
    for (const child of present) {
      const contour = place(child, level + 1);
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
    // Centre the parent over its children; a lone binary child leans to its own side.
    let centre = (shifts[0] + shifts[shifts.length - 1]) / 2;
    if (children.length === 2 && present.length === 1) centre = children[0] ? (TREE_W + sep) / 2 : -(TREE_W + sep) / 2;
    present.forEach((child, i) => shiftSubtree(child, shifts[i] - centre));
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
  const arrayH = sizeOf(array, 'cells', column).h;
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
  const arrayW = sizeOf(array, 'cells', column).w;
  let spareY = 0;
  ids.forEach((id) => {
    if (local.has(id)) return;
    local.set(id, { x: arrayW + 48, y: spareY, style: 'struct', cellW: CELL_W });
    spareY += sizeOf(g.nodes.get(id)!, 'struct').h + 30;
  });
  return local;
}

/**
 * Deterministic Fruchterman–Reingold. Starts from the previous frame's positions when the
 * node existed (so the picture is stable), otherwise from a circle ordered by age.
 */
function layoutForce(ids: string[], g: Graph, previous: Map<string, Pt>, age: Map<string, number>): Local {
  const n = ids.length;
  const size = (id: string) => {
    const node = g.nodes.get(id)!;
    return sizeOf(node, isArrayNode(node) ? 'cells' : 'struct');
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
    const style: NodeStyle = isArrayNode(node) ? 'cells' : 'struct';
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

/* ------------------------------------------------------------ the fold */

export function buildScenes(frames: TraceFrame[], mode: ViewMode): Scene[] {
  const age = new Map<string, number>();
  let counter = 0;
  let previousLocal = new Map<string, Pt>();
  let previousScene: Scene | null = null;
  const hints: Hints = { stackArrays: new Set(), queueArrays: new Set(), stackNodes: new Set() };
  const lastTop = new Map<string, number>();
  const lastAction = new Map<string, { verb: 'push' | 'pop'; at: number; step: number }>();

  return frames.map((frame) => {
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
    const live = {
      ...frame,
      nodes: kept,
      edges: frame.edges.filter((edge) => {
        const from = keptById.get(edge.from);
        return !(edge.to && owned.has(edge.to) && from && !isArrayNode(from));
      }),
    };
    const g = graphOf(live);
    const boxes = new Map<string, Box>();
    const structures: Structure[] = [];
    const nextLocal = new Map<string, Pt>();

    let cursorX = 0;
    let cursorY = 0;
    let rowHeight = 0;
    components(live, age).forEach((ids, index) => {
      let kind: StructureKind = mode === 'graph' && ids.length > 1 ? 'graph' : classify(ids, g, hints);
      // A list hanging from `top` (or one that ever did) is a linked stack.
      if (kind === 'list' && (ids.some((id) => hints.stackNodes.has(id))
        || frame.stack_vars.some((variable) => STACK_POINTERS.has(variable.name) && ids.includes(variable.value)))) {
        kind = 'stack';
        ids.forEach((id) => hints.stackNodes.add(id));
      }
      const single = (style: NodeStyle): Local => new Map([[ids[0], { x: 0, y: 0, style, cellW: CELL_W }]]);
      let local: Local;
      if (kind === 'stack') local = ids.length === 1 && isArrayNode(g.nodes.get(ids[0])!) ? single('stack') : layoutStackChain(ids, g, frame);
      else if (kind === 'matrix') local = single('matrix');
      else if (kind === 'tree') local = layoutTree(ids, g, frame, age);
      else if (kind === 'buckets') local = layoutBuckets(ids, g);
      else if (kind === 'graph') local = layoutForce(ids, g, previousLocal, age);
      else if (kind === 'dlist') {
        const field = g.out.get(ids[0])!.find((edge) => edge.field === 'next')?.field ?? g.out.get(ids[0])![0]?.field ?? null;
        local = layoutChain(ids, g, frame, field);
      } else local = layoutChain(ids, g, frame, null);

      let w = 0;
      let h = 0;
      local.forEach((item, id) => {
        const size = sizeOf(g.nodes.get(id)!, item.style, item.cellW);
        w = Math.max(w, item.x + size.w);
        h = Math.max(h, item.y + size.h);
      });
      if (cursorX > 0 && cursorX + w > ROW_LIMIT) {
        cursorX = 0;
        cursorY += rowHeight + STRUCTURE_GAP;
        rowHeight = 0;
      }
      local.forEach((item, id) => {
        const size = sizeOf(g.nodes.get(id)!, item.style, item.cellW);
        const box: Box = { id, x: cursorX + item.x, y: cursorY + item.y, w: size.w, h: size.h, style: item.style, cellW: item.cellW, kind, structure: index };
        if (item.style === 'stack') {
          box.top = lastTop.get(id) ?? g.nodes.get(id)!.fields.length - 1;
          const action = lastAction.get(id);
          if (action) box.action = { verb: action.verb, at: action.at, fresh: action.step === frame.step };
        }
        boxes.set(id, box);
        nextLocal.set(id, { x: item.x + size.w / 2, y: item.y + size.h / 2 });
      });
      structures.push({ kind, ids, x: cursorX, y: cursorY, w, h });
      cursorX += w + STRUCTURE_GAP;
      rowHeight = Math.max(rowHeight, h);
    });

    // Freed blocks stay where they were (drawn as ghosts), so a dangling pointer still has a target.
    frame.nodes.filter((node) => node.freed).forEach((node) => {
      const old = previousScene?.boxes.get(node.id);
      const size = sizeOf(node, old?.style ?? 'struct', old?.cellW);
      boxes.set(node.id, old ? { ...old, w: size.w, h: size.h } : {
        id: node.id, x: cursorX, y: cursorY, w: size.w, h: size.h, style: 'struct', cellW: CELL_W, kind: 'struct', structure: -1,
      });
      if (!old) cursorX += size.w + GAP_X;
    });

    let width = 0;
    let height = 0;
    boxes.forEach((box) => { width = Math.max(width, box.x + box.w); height = Math.max(height, box.y + box.h); });
    previousLocal = nextLocal;
    const scene: Scene = { boxes, structures, width, height };
    previousScene = scene;
    return scene;
  });
}
