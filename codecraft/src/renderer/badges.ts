/**
 * Pointer-variable labels ("badges") for the universal stage, laid out as pure data.
 *
 * - One label per (variable name, node): the same name held in several recursive frames
 *   (`root` in every `insert` call) collapses into `root ×3`; the running call's copy is `active`.
 * - Labels go in lanes around their node: rows above it first, then rows below it; a row wraps
 *   once it runs past the node's width (or ROW_RUN). A lane is
 *   taken only if the label overlaps no node box, no other label and no extra obstacle, so labels
 *   never sit on a parent tree node or on the structure caption.
 * - A NULL pointer sits beside the node it last held (`curr ⏚` after walking off the end); one
 *   that never held a node goes to the NULL strip.
 */
import type { StackVar, TraceFrame } from '@/lib/trace';
import type { Rect } from './geometry';
import type { Scene } from './scene';

export const BADGE_H = 20;
const ROW = BADGE_H + 3;
const GAP = 4;
/** A row of labels may run this wide past its node's left edge (or the node's width) before wrapping. */
const ROW_RUN = 120;
/** 11px mono label: about 6.6px per character plus padding and border. */
export const badgeWidth = (text: string) => Math.ceil(text.length * 7.2 + 20);

export type BadgeSpot = {
  /** Stable across steps while the variable lives, so the label glides from node to node. */
  key: string;
  text: string;
  name: string;
  node: string;
  /** Scene coordinates of the label's top-left. */
  x: number;
  y: number;
  w: number;
  /** How many frames hold this name at this node (recursion), 1 otherwise. */
  count: number;
  /** Frames that hold it, outermost first (for the tooltip). */
  frames: string[];
  /** The innermost (running) call holds this pointer. */
  active: boolean;
  dangling: boolean;
  /** The variable is NULL now; the label marks the node it last held. */
  isNull: boolean;
  dimmed: boolean;
};

export type NullStrip = { key: string; label: string; name: string; dimmed: boolean };

const isAddress = (value: string) => /^0x[0-9a-f]+$/i.test(value);
const pointerish = (variable: StackVar) => variable.type.includes('*') || isAddress(variable.value) || variable.value === 'NULL';
const varKey = (variable: StackVar) => `${variable.frame_depth ?? 0}:${variable.name}:${variable.address}`;

/** Any address (node id or a field's address) -> the node that contains it. */
export function holderMap(frame: TraceFrame): Map<string, string> {
  const owner = new Map<string, string>();
  frame.nodes.forEach((node) => {
    owner.set(node.id, node.id);
    node.fields.forEach((field) => { if (!owner.has(field.address)) owner.set(field.address, node.id); });
  });
  return owner;
}

/** For each variable that is NULL at step `k`, the node it last held in an earlier step (if any). */
export function lastHeld(frames: TraceFrame[], k: number): Map<string, string> {
  const wanted = new Set(frames[k].stack_vars.filter((variable) => variable.value === 'NULL').map(varKey));
  const found = new Map<string, string>();
  for (let i = k - 1; i >= 0 && wanted.size > 0; i -= 1) {
    const owner = holderMap(frames[i]);
    const live = new Set(frames[i].stack_vars.map(varKey));
    // A variable missing at step i was born after it: a new call (recursion reuses the same
    // depth and stack address) or a new scope. What an earlier one held is not its history.
    wanted.forEach((key) => { if (!live.has(key)) wanted.delete(key); });
    for (const variable of frames[i].stack_vars) {
      const key = varKey(variable);
      if (!wanted.has(key) || !isAddress(variable.value)) continue;
      wanted.delete(key);
      const node = owner.get(variable.value);
      if (node) found.set(key, node);
    }
  }
  return found;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

type Group = { name: string; node: string; vars: StackVar[]; isNull: boolean; dangling: boolean };

/**
 * Labels for step `k`. `obstacles` are extra rectangles to keep clear (structure captions),
 * in scene coordinates.
 */
export function layoutBadges(frames: TraceFrame[], k: number, scene: Scene, obstacles: Rect[] = []): { spots: BadgeSpot[]; strip: NullStrip[] } {
  const frame = frames[k];
  const owner = holderMap(frame);
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  const held = lastHeld(frames, k);
  const innermost = Math.max(-1, ...frame.stack_vars.map((variable) => variable.frame_depth ?? 0));

  // 1. Group by (name, node).
  const groups = new Map<string, Group>();
  const strip: NullStrip[] = [];
  const stripNames = new Map<string, number>();
  for (const variable of frame.stack_vars) {
    if (!pointerish(variable) || variable.value === '?') continue;
    let node: string | undefined;
    let isNull = false;
    if (variable.value === 'NULL') {
      node = held.get(varKey(variable));
      isNull = true;
      if (!node || !scene.boxes.has(node)) {
        const seen = stripNames.get(variable.name) ?? 0;
        stripNames.set(variable.name, seen + 1);
        strip.push({ key: varKey(variable), label: seen ? `${variable.name} · ${variable.frame}` : variable.name, name: variable.name, dimmed: Boolean(variable.dimmed) });
        continue;
      }
    } else {
      node = owner.get(variable.value);
      if (!node || !scene.boxes.has(node)) continue;
      if (nodes.get(node)?.label === variable.name) continue; // the array/struct is the variable itself
    }
    const id = `${variable.name}@${node}@${isNull ? 'null' : 'live'}`;
    const group = groups.get(id) ?? { name: variable.name, node, vars: [], isNull, dangling: Boolean(nodes.get(node)?.freed) && !isNull };
    group.vars.push(variable);
    groups.set(id, group);
  }

  // 2. The same name at two different nodes needs the frame to tell them apart.
  const nodesPerName = new Map<string, Set<string>>();
  groups.forEach((group) => nodesPerName.set(group.name, (nodesPerName.get(group.name) ?? new Set()).add(group.node)));

  // 3. Lanes, node by node in scene order, labels in variable order.
  const boxes = [...scene.boxes.values()];
  const blocked: Rect[] = [
    ...boxes.map((box) => (box.style === 'tree'
      // Tree circles also carry an address label below and NULL stubs at the sides.
      ? { x: box.x - 10, y: box.y, w: box.w + 20, h: box.h + 16 }
      : { x: box.x, y: box.y, w: box.w, h: box.h })),
    ...obstacles,
  ];
  const used = new Map<string, number>(); // `${node}|${side}|${row}` -> width used
  const spots: BadgeSpot[] = [];
  const order = new Map(boxes.map((box, i) => [box.id, i]));
  const sorted = [...groups.values()].sort((a, b) => (order.get(a.node) ?? 0) - (order.get(b.node) ?? 0));
  for (const group of sorted) {
    const box = scene.boxes.get(group.node)!;
    const vars = [...group.vars].sort((a, b) => (a.frame_depth ?? 0) - (b.frame_depth ?? 0));
    const count = vars.length;
    const deepest = vars[vars.length - 1];
    const distinct = (nodesPerName.get(group.name)?.size ?? 1) > 1;
    const text = `${group.name}${count > 1 ? ` ×${count}` : ''}${distinct && count === 1 ? ` · ${deepest.frame}` : ''}${group.isNull ? ' ⏚' : ''}${group.dangling ? ' dangling' : ''}`;
    const w = badgeWidth(text);
    const below = box.y + box.h + (box.style === 'tree' ? 18 : 6);
    const candidates: { side: string; row: number; y: number }[] = [
      ...[0, 1, 2, 3].map((row) => ({ side: 'above', row, y: box.y - 6 - (row + 1) * ROW })),
      ...[0, 1, 2].map((row) => ({ side: 'below', row, y: below + row * ROW })),
    ];
    let chosen: Rect | null = null;
    let chosenKey = '';
    for (const candidate of candidates) {
      const slot = `${group.node}|${candidate.side}|${candidate.row}`;
      const run = used.get(slot) ?? 0;
      // Wrap instead of running across the neighbours (the first label in a row always fits).
      if (run > 0 && run + w > Math.max(box.w, ROW_RUN)) continue;
      const rect = { x: box.x + 2 + run, y: candidate.y, w, h: BADGE_H };
      if (blocked.some((other) => overlaps(rect, other))) continue;
      chosen = rect;
      chosenKey = slot;
      break;
    }
    if (!chosen) {
      // Nowhere clear: the top row, as before (rare; the stage stays readable on hover).
      const slot = `${group.node}|above|0`;
      chosen = { x: box.x + 2 + (used.get(slot) ?? 0), y: box.y - 6 - ROW, w, h: BADGE_H };
      chosenKey = slot;
    }
    used.set(chosenKey, (used.get(chosenKey) ?? 0) + w + GAP);
    blocked.push(chosen);
    spots.push({
      key: varKey(vars[0]),
      text,
      name: group.name,
      node: group.node,
      x: chosen.x,
      y: chosen.y,
      w,
      count,
      frames: vars.map((variable) => variable.frame),
      active: (deepest.frame_depth ?? 0) === innermost && innermost > 0,
      dangling: group.dangling,
      isNull: group.isNull,
      dimmed: vars.every((variable) => Boolean(variable.dimmed)),
    });
  }
  return { spots, strip };
}
