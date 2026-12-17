import type { HeapNode, Step, Var } from '@/lib/types';
import { persistOrder } from './slotOrder';

/*
 * Pure model for the linked-list stage. Everything here is a function of the trace,
 * so stepping backward or scrubbing always reproduces the same picture.
 */

/* ---------- Geometry (world units, px at scale 1) ---------- */
export const NODE_W = 156;
export const NODE_H = 64;
export const DATA_W = 64;
export const PITCH = 224;
export const ROW_GAP = 156;
export const LEFT = 48;
export const TOP = 118;
export const BADGE_H = 22;
export const SOCKET_INSET = 16;

export type Pt = { x: number; y: number };

/* ---------- Model types ---------- */
/** Normalised pointer field: an address, 'NULL', or '?' when not yet written. */
export type NextValue = string;

export type ListNodeView = {
  addr: string;
  data: string;
  next: NextValue;
  slot: number;
  /** 1 = floating below the row: allocated but never linked into the list yet. */
  row: 0 | 1;
  /** Reachable by walking from the head pointer. */
  inHeadChain: boolean;
};

export type Role = {
  key: string;
  name: string;
  label: string;
  target: string | null;
  /** Holds an address that is no longer a live heap block (after free). */
  dangling: boolean;
  color: string;
};

export type ListFrame = {
  order: string[];
  nodes: Map<string, ListNodeView>;
  roles: Role[];
  head: string | null;
  headName: string;
  slots: number;
};

/* ---------- Roles ---------- */
const ROLE_COLORS: Record<string, string> = {
  head: '#f59e0b',
  tail: '#f0616d',
  curr: '#7dcfff',
  cur: '#7dcfff',
  current: '#7dcfff',
  p: '#7dcfff',
  walk: '#7dcfff',
  prev: '#c4a7e7',
  temp: '#5ec28f',
  tmp: '#5ec28f',
  n: '#5ec28f',
  node: '#5ec28f',
  newnode: '#5ec28f',
  next: '#f2a65a',
  nxt: '#f2a65a',
  // Index cursors and stack/queue ends.
  top: '#f59e0b',
  front: '#5ec28f',
  rear: '#f0616d',
  i: '#7dcfff',
  j: '#c4a7e7',
  k: '#f2a65a',
  mid: '#f2a65a',
  lo: '#5ec28f',
  low: '#5ec28f',
  hi: '#f0616d',
  high: '#f0616d',
};
const FALLBACK_COLOR = '#c3cbd8';
export const roleColor = (name: string) => ROLE_COLORS[name.toLowerCase()] ?? FALLBACK_COLOR;

const isAddress = (value: string) => /^0x[0-9a-f]+$/i.test(value);
const isPointerVar = (v: Var) => v.type.includes('*') || isAddress(v.value) || v.value === 'NULL';
/** The engine injects a `void *head` placeholder; it is not a real program variable. */
const isShim = (v: Var) => v.name === 'head' && v.type.replace(/\s+/g, '') === 'void*' && (v.value === 'NULL' || v.value === '?');

/** The stack pointer the list hangs from: `head` when present, else the first real pointer in main. */
export function canvasAnchor(step: Step): { name: string; value: string } {
  const pointers = step.frames.flatMap((frame, frameIndex) =>
    frame.vars.filter((v) => isPointerVar(v) && !isShim(v)).map((variable) => ({ frameIndex, variable })));
  const head = step.frames[0]?.vars.find((variable) => variable.name === 'head' && !isShim(variable));
  if (head) return { name: head.name, value: head.value };
  const preferred = pointers.find((hit) => hit.frameIndex === 0) ?? pointers[0];
  if (preferred) return { name: preferred.variable.name, value: preferred.variable.value };
  return { name: 'head', value: 'NULL' };
}

export function nextOf(node: HeapNode): NextValue {
  const link = node.links?.find((item) => item.field === 'next');
  const raw = (link ? link.target : node.next) || '?';
  return raw === '0x0' ? 'NULL' : raw;
}

/** A trace the list stage can draw: every heap node has only a `next` pointer. */
export function isListTrace(steps: Step[]): boolean {
  let sawNode = false;
  for (const step of steps) {
    for (const node of step.heap) {
      sawNode = true;
      if (node.links?.some((link) => link.field !== 'next')) return false;
    }
  }
  return sawNode;
}

function rolesOf(step: Step, live: Set<string>): Role[] {
  const seen = new Set<string>();
  const roles: Role[] = [];
  step.frames.forEach((frame) => {
    frame.vars.forEach((variable) => {
      if (!isPointerVar(variable) || isShim(variable) || variable.value === '?') return;
      const outer = seen.has(variable.name);
      seen.add(variable.name);
      const value = variable.value === '0x0' ? 'NULL' : variable.value;
      roles.push({
        key: `${frame.fn}:${variable.name}`,
        name: variable.name,
        label: outer ? `${variable.name} · ${frame.fn}` : variable.name,
        target: live.has(value) ? value : null,
        dangling: isAddress(value) && !live.has(value),
        color: roleColor(variable.name),
      });
    });
  });
  return roles;
}

/**
 * Folds the whole trace into per-step layouts.
 * - Slot order persists between steps, so rewiring never shuffles boxes by itself.
 * - When the head chain reaches every live node, the row snaps to list order (the settle beat).
 * - A freshly allocated node floats below the row until it first joins the head chain.
 * - A new node whose first link is to the list's front node (push front) floats in front of the row
 *   from the moment it is allocated, so it never has to cross the row to join it.
 */
export function buildListFrames(steps: Step[]): ListFrame[] {
  let order: string[] = [];
  const established = new Set<string>();
  const views = steps.map((step) => {
    const heap = new Map(step.heap.map((node) => [node.addr, node]));
    const anchor = canvasAnchor(step);
    const head = heap.has(anchor.value) ? anchor.value : null;
    const chain: string[] = [];
    for (let cursor = head; cursor && heap.has(cursor) && !chain.includes(cursor); cursor = nextOf(heap.get(cursor)!)) {
      chain.push(cursor);
    }
    return { heap, anchor, head, chain };
  });
  const front = frontBound(views);

  return views.map(({ heap, anchor, head, chain }, index) => {
    const step = steps[index];
    order = persistOrder(order, [...heap.keys()], chain);
    // Nodes bound for the front go before the row (persistOrder appends new ones at the end).
    const ahead = order.filter((addr) => front.has(addr) && !chain.includes(addr) && !established.has(addr));
    if (ahead.length) order = [...ahead, ...order.filter((addr) => !ahead.includes(addr))];
    const chainSet = new Set(chain);
    chain.forEach((addr) => established.add(addr));

    const nodes = new Map<string, ListNodeView>();
    order.forEach((addr, slot) => {
      const node = heap.get(addr)!;
      nodes.set(addr, {
        addr,
        data: node.data,
        next: nextOf(node),
        slot,
        row: !established.has(addr) && !chainSet.has(addr) ? 1 : 0,
        inHeadChain: chainSet.has(addr),
      });
    });

    return { order: [...order], nodes, roles: rolesOf(step, new Set(heap.keys())), head, headName: anchor.name, slots: order.length };
  });
}

type StepView = { heap: Map<string, HeapNode>; head: string | null; chain: string[] };

/**
 * Nodes whose first written `next` is the list's front node at that step while they are not in the
 * list yet: a push front. Looking ahead keeps the picture a pure function of the whole trace.
 */
function frontBound(views: StepView[]): Set<string> {
  const decided = new Set<string>();
  const front = new Set<string>();
  views.forEach(({ heap, head, chain }) => {
    heap.forEach((node, addr) => {
      if (decided.has(addr)) return;
      const next = nextOf(node);
      if (next === '?') return;
      decided.add(addr);
      if (head && next === head && !chain.includes(addr)) front.add(addr);
    });
  });
  return front;
}

/* ---------- Diff between two frames ---------- */
export type Rewire = { from: string; oldTo: NextValue; newTo: NextValue };
export type ListDiff = {
  rewires: Rewire[];
  added: string[];
  removed: string[];
  moved: { role: Role; was: string | null }[];
};

export function diffFrames(before: ListFrame | undefined, after: ListFrame): ListDiff {
  if (!before) return { rewires: [], added: [...after.nodes.keys()], removed: [], moved: [] };
  const rewires: Rewire[] = [];
  after.nodes.forEach((node, addr) => {
    const old = before.nodes.get(addr);
    if (old && old.next !== node.next && node.next !== '?') rewires.push({ from: addr, oldTo: old.next, newTo: node.next });
  });
  const added = [...after.nodes.keys()].filter((addr) => !before.nodes.has(addr));
  const removed = [...before.nodes.keys()].filter((addr) => !after.nodes.has(addr));
  const moved = after.roles.flatMap((role) => {
    const old = before.roles.find((item) => item.key === role.key);
    return old && (old.target !== role.target || old.dangling !== role.dangling) ? [{ role, was: old.target }] : [];
  });
  return { rewires, added, removed, moved };
}

/* ---------- Plain-English micro-captions ---------- */
const PREFERRED_EXPR = ['prev', 'curr', 'cur', 'current', 'temp', 'tmp', 'n', 'node', 'newnode', 'tail', 'head', 'p'];

function label(frame: ListFrame | undefined, addr: string) {
  const node = frame?.nodes.get(addr);
  if (!node) return addr;
  return node.data === '?' ? addr : `[${node.data}]`;
}

function pointerExpr(frame: ListFrame, addr: string) {
  const holders = frame.roles.filter((role) => role.target === addr);
  const best = PREFERRED_EXPR.map((name) => holders.find((role) => role.name.toLowerCase() === name)).find(Boolean) ?? holders[0];
  return best ? `${best.name}->next` : `${label(frame, addr)}->next`;
}

export function captionFor(before: ListFrame | undefined, after: ListFrame, diff: ListDiff, fallback: string): string {
  // The first step has nothing to compare with: everything in memory is "new", but nothing just happened.
  if (!before) return fallback;
  const rewire = diff.rewires[0];
  if (rewire && before) {
    const expr = pointerExpr(after, rewire.from);
    const src = label(after, rewire.from);
    if (rewire.newTo === 'NULL') return `${expr} is set to NULL, so ${src} is now the last node`;
    const dst = label(after, rewire.newTo);
    const skipped = rewire.oldTo !== 'NULL' && rewire.oldTo !== '?' ? before.nodes.get(rewire.oldTo) : undefined;
    if (skipped && skipped.next === rewire.newTo) {
      return `Bypassing node ${label(before, rewire.oldTo)}: ${expr} now points directly to ${dst}`;
    }
    // A node outside the list linking to its first node: the push-front link, not a reversal.
    if (rewire.newTo === after.head && !after.nodes.get(rewire.from)?.inHeadChain) {
      return `${expr} = ${after.headName}: ${src} now points to the front node ${dst}`;
    }
    const fromSlot = before.nodes.get(rewire.from)?.slot ?? 0;
    const toSlot = before.nodes.get(rewire.newTo)?.slot ?? after.nodes.get(rewire.newTo)?.slot ?? 0;
    if (toSlot < fromSlot) return `Reversing: ${expr} now points back to ${dst}`;
    if (rewire.oldTo === '?') return `${expr} links ${src} to ${dst}`;
    return `${expr} moves from ${rewire.oldTo === 'NULL' ? 'NULL' : label(before, rewire.oldTo)} to ${dst}`;
  }
  if (diff.removed.length) return `Node ${label(before, diff.removed[0])} is freed and leaves the heap`;
  if (diff.added.length) return `malloc creates a new node at ${diff.added[0]}, not linked to anything yet`;
  const move = diff.moved[0];
  if (move) {
    const { role } = move;
    if (role.dangling) return `${role.name} still holds a freed address: it is now a dangling pointer`;
    if (!role.target) return `${role.name} is now NULL`;
    if (role.name.toLowerCase() === after.headName.toLowerCase()) return `${role.name} now points to ${label(after, role.target)}, the new front of the list`;
    return `${role.name} moves to ${label(after, role.target)}`;
  }
  return fallback;
}

/* ---------- Positions and arc routing ---------- */
export const nodeOrigin = (view: Pick<ListNodeView, 'slot' | 'row'>): Pt => ({ x: LEFT + view.slot * PITCH, y: TOP + view.row * ROW_GAP });
export const socketPoint = (origin: Pt): Pt => ({ x: origin.x + NODE_W - SOCKET_INSET, y: origin.y + NODE_H / 2 });

/** How an arrow travels: next door, over the row (skip), under the row (backward), between rows, or a stub. */
export type RouteKind = 'adjacent' | 'over' | 'under' | 'up' | 'down' | 'stub';

export function routeKind(from: Pick<ListNodeView, 'slot' | 'row'>, to: Pick<ListNodeView, 'slot' | 'row'> | null): RouteKind {
  if (!to) return 'stub';
  if (to.row !== from.row) return to.row < from.row ? 'up' : 'down';
  const delta = to.slot - from.slot;
  if (delta === 1) return 'adjacent';
  return delta > 1 ? 'over' : 'under';
}

export type Route = { c1: Pt; c2: Pt; end: Pt };

/** Control points for a cubic from the socket at `s` to a node whose top-left is `t`. */
export function route(kind: RouteKind, s: Pt, t: Pt | null): Route {
  if (kind === 'stub' || !t) {
    const end = { x: s.x + 40, y: s.y };
    return { c1: { x: s.x + 14, y: s.y }, c2: { x: end.x - 14, y: end.y }, end };
  }
  switch (kind) {
    case 'adjacent': {
      const end = { x: t.x, y: t.y + NODE_H / 2 };
      const pull = Math.max(30, (end.x - s.x) * 0.45);
      return { c1: { x: s.x + pull, y: s.y }, c2: { x: end.x - pull, y: end.y }, end };
    }
    case 'over': {
      // Rise above the badges of the skipped nodes and land on the target's top edge.
      const end = { x: t.x + NODE_W * 0.42, y: t.y };
      const lift = t.y - 104;
      return { c1: { x: s.x + 56, y: lift }, c2: { x: end.x - 28, y: lift }, end };
    }
    case 'under': {
      // Dip below the row and come back up into the target's bottom edge.
      const end = { x: t.x + NODE_W * 0.58, y: t.y + NODE_H };
      const dip = t.y + NODE_H + 92;
      return { c1: { x: s.x + 44, y: dip }, c2: { x: end.x + 28, y: dip }, end };
    }
    case 'up': {
      const end = { x: t.x + NODE_W * 0.5, y: t.y + NODE_H };
      return { c1: { x: s.x + 70, y: s.y }, c2: { x: end.x, y: end.y + 70 }, end };
    }
    case 'down': {
      const end = { x: t.x + NODE_W * 0.5, y: t.y };
      return { c1: { x: s.x + 70, y: s.y }, c2: { x: end.x, y: end.y - 70 }, end };
    }
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpPt = (a: Pt, b: Pt, t: number): Pt => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });

/**
 * Beat 2: the arrowhead detaches from the old target and arcs through space to the new one.
 * The endpoint follows a quadratic arc lifted away from the row; control points blend.
 */
export function morphRoute(from: Route, to: Route, t: number, liftDown: boolean): Route {
  const mid = { x: (from.end.x + to.end.x) / 2, y: (from.end.y + to.end.y) / 2 + (liftDown ? 86 : -86) };
  const u = 1 - t;
  const end = {
    x: u * u * from.end.x + 2 * u * t * mid.x + t * t * to.end.x,
    y: u * u * from.end.y + 2 * u * t * mid.y + t * t * to.end.y,
  };
  return { c1: lerpPt(from.c1, to.c1, t), c2: lerpPt(from.c2, to.c2, t), end };
}

export const pathOf = (s: Pt, r: Route) =>
  `M ${s.x.toFixed(1)} ${s.y.toFixed(1)} C ${r.c1.x.toFixed(1)} ${r.c1.y.toFixed(1)}, ${r.c2.x.toFixed(1)} ${r.c2.y.toFixed(1)}, ${r.end.x.toFixed(1)} ${r.end.y.toFixed(1)}`;

/** World size needed to draw a frame, including arcs above and below the row. */
export function worldSize(frame: ListFrame, extraSlots = 0) {
  const hasFloating = [...frame.nodes.values()].some((node) => node.row === 1);
  const width = LEFT * 2 + Math.max(1, frame.slots + extraSlots) * PITCH + 40;
  const height = TOP + NODE_H + (hasFloating ? ROW_GAP : 0) + 112;
  return { width, height };
}
