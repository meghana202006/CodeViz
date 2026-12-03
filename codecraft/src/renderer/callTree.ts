/**
 * Function-call tree (the "recursion tree").
 *
 * Every call the program makes becomes a node: its function, the arguments it was called
 * with, the step it started, the step it returned, and the value it returned. The tree is
 * folded over the whole trace and laid out once, so a node never moves while the learner
 * scrubs: calls simply appear when they start and turn "done" when they return.
 *
 * Pure and side-effect free (see `callStatusAt` for the per-step picture).
 */
import type { TraceFrame } from '@/lib/trace';

export type CallNode = {
  id: number;
  fn: string;
  /** Arguments as shown in the label, e.g. ["4"] or ["→50", "30"]. */
  args: string[];
  /** Parameter names, parallel to `args` (for tooltips and the stack rail). */
  params: string[];
  parent: number | null;
  children: number[];
  depth: number;
  /** 1-based call order: the order in which calls started. */
  order: number;
  /** Frame index (0-based) where the call started and where it returned (null: never returned). */
  start: number;
  end: number | null;
  ret?: string;
  /** Layout: centre x, top y and width, in world px. */
  x: number;
  y: number;
  w: number;
};

export type CallTree = {
  nodes: CallNode[];
  /** Some function was on the stack twice at once. */
  recursive: boolean;
  /** Names of the functions that recursed. */
  recursiveFns: string[];
  maxDepth: number;
  width: number;
  height: number;
};

export type CallStatus = 'hidden' | 'active' | 'waiting' | 'returning' | 'done';

export const CALL_H = 40;
export const CALL_LEVEL = 68;
const SIBLING_GAP = 18;
const CHAR_W = 7.6;

const HEX = /^0x[0-9a-f]+$/i;

export const callLabel = (node: Pick<CallNode, 'fn' | 'args'>) => `${node.fn}(${node.args.join(', ')})`;

/** A pointer argument reads better as the key of the node it points at ("→50") than as an address. */
function argText(value: string, frame: TraceFrame): string {
  if (value === 'NULL') return 'NULL';
  if (!HEX.test(value)) return value.length > 14 ? `${value.slice(0, 12)}…` : value;
  const node = frame.nodes.find((item) => item.id === value);
  const key = node?.fields.find((field) => !field.pointer && field.value !== '?' && !field.value.startsWith('{'));
  if (node && key && !node.fields.every((field) => /^\[\d+\]$/.test(field.name))) return `→${key.value}`;
  if (node?.label) return `&${node.label}`;
  return `0x…${value.slice(-4)}`;
}

/** Return values that are addresses read the same way as pointer arguments. */
export function retText(value: string | undefined, frame: TraceFrame | undefined): string | undefined {
  if (value === undefined) return undefined;
  return frame ? argText(value, frame) : value;
}

function widthOf(node: Pick<CallNode, 'fn' | 'args'>): number {
  return Math.max(72, Math.round(callLabel(node).length * CHAR_W + 30));
}

export function buildCallTree(frames: TraceFrame[]): CallTree {
  const nodes: CallNode[] = [];
  const open: number[] = [];
  let recursive = false;
  const recursiveFns = new Set<string>();
  let maxDepth = 0;

  const close = (at: number, ret?: string) => {
    const id = open.pop();
    if (id === undefined) return;
    const node = nodes[id];
    if (node.end === null) node.end = at;
    if (ret !== undefined && node.ret === undefined) node.ret = ret;
  };

  frames.forEach((frame, i) => {
    const stack = frame.call_stack.filter((fn) => fn !== 'global');
    // Calls that are no longer on the stack (or a different function sits at that depth) ended.
    let keep = 0;
    while (keep < open.length && keep < stack.length && nodes[open[keep]].fn === stack[keep]) keep += 1;
    while (open.length > keep) close(Math.max(0, i - 1));

    while (open.length < stack.length) {
      const depth = open.length;
      const parent = depth ? open[depth - 1] : null;
      const vars = frame.stack_vars.filter((variable) => variable.frame_depth === depth);
      const node: CallNode = {
        id: nodes.length,
        fn: stack[depth],
        args: vars.map((variable) => argText(variable.value, frame)),
        params: vars.map((variable) => variable.name),
        parent,
        children: [],
        depth,
        order: nodes.length + 1,
        start: i,
        end: null,
        x: 0,
        y: depth * CALL_LEVEL,
        w: 0,
      };
      node.w = widthOf(node);
      nodes.push(node);
      if (parent !== null) nodes[parent].children.push(node.id);
      open.push(node.id);
      maxDepth = Math.max(maxDepth, depth);
      if (stack.slice(0, depth).includes(node.fn)) {
        recursive = true;
        recursiveFns.add(node.fn);
      }
    }

    // A return frame still shows the returning call on the stack; it pops right after.
    if (frame.event === 'return' && open.length && open.length === stack.length) {
      close(i, frame.return_value);
    }
  });

  // Tidy layout: each subtree gets the width of its children side by side (or its own label),
  // and a parent is centred over its children.
  const span = new Map<number, number>();
  const measure = (id: number): number => {
    const node = nodes[id];
    const kids = node.children.reduce((sum, child) => sum + measure(child), 0) + Math.max(0, node.children.length - 1) * SIBLING_GAP;
    const value = Math.max(node.w, kids);
    span.set(id, value);
    return value;
  };
  const place = (id: number, left: number) => {
    const node = nodes[id];
    const width = span.get(id)!;
    node.x = left + width / 2;
    const kids = node.children.reduce((sum, child) => sum + span.get(child)!, 0) + Math.max(0, node.children.length - 1) * SIBLING_GAP;
    let cursor = left + (width - kids) / 2;
    node.children.forEach((child) => {
      place(child, cursor);
      cursor += span.get(child)! + SIBLING_GAP;
    });
  };
  let left = 0;
  nodes.filter((node) => node.parent === null).forEach((root) => {
    measure(root.id);
    place(root.id, left);
    left += span.get(root.id)! + SIBLING_GAP * 2;
  });

  return {
    nodes,
    recursive,
    recursiveFns: [...recursiveFns],
    maxDepth,
    width: Math.max(0, left - SIBLING_GAP * 2),
    height: nodes.length ? (maxDepth * CALL_LEVEL) + CALL_H : 0,
  };
}

/** Where every call stands at frame `index` (0-based). */
export function callStatusAt(tree: CallTree, index: number): CallStatus[] {
  const statuses: CallStatus[] = tree.nodes.map((node) => {
    if (node.start > index) return 'hidden';
    if (node.end !== null && node.end < index) return 'done';
    if (node.end === index) return 'returning';
    return 'waiting';
  });
  // The deepest call still running is the one executing right now.
  let deepest = -1;
  tree.nodes.forEach((node, i) => {
    if (statuses[i] === 'waiting' && (deepest < 0 || node.depth >= tree.nodes[deepest].depth)) deepest = i;
  });
  if (deepest >= 0 && !statuses.includes('returning')) statuses[deepest] = 'active';
  return statuses;
}

/** The calls on the stack at frame `index`, outermost first. */
export function openCallsAt(tree: CallTree, index: number): CallNode[] {
  return tree.nodes
    .filter((node) => node.start <= index && (node.end === null || node.end >= index))
    .sort((a, b) => a.depth - b.depth);
}

/** One plain sentence about what the call tree did on this step. */
export function callCaption(tree: CallTree, index: number, frames: TraceFrame[]): string | null {
  const started = tree.nodes.find((node) => node.start === index);
  if (started) {
    const parent = started.parent !== null ? tree.nodes[started.parent] : null;
    return parent ? `${callLabel(parent)} calls ${callLabel(started)}` : `${callLabel(started)} starts`;
  }
  const returned = tree.nodes.find((node) => node.end === index);
  if (returned) {
    const parent = returned.parent !== null ? tree.nodes[returned.parent] : null;
    const value = retText(returned.ret, frames[index]);
    if (value === undefined) return parent ? `${callLabel(returned)} finishes, back to ${parent.fn}` : `${callLabel(returned)} finishes`;
    return parent ? `${callLabel(returned)} returns ${value} to ${callLabel(parent)}` : `${callLabel(returned)} returns ${value}`;
  }
  return null;
}
