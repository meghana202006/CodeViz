import type { SelectionRange, Step } from '@/lib/types';
import type { FrameEdge, FrameNode, StackVar, TraceFrame } from '@/lib/trace';
import { describePassChanges, extractCIdentifiers } from '@/src/utils/stepFacts';

/**
 * Bundled samples are hand-written `Step`s. This builds the canonical frame for
 * one so every trace, mock or real, goes through the same renderer.
 * Real tracer steps carry their original frame on `step.frame` and skip this.
 */
const isAddress = (value: string) => /^0x[0-9a-f]+$/i.test(value);

function shift(base: string, index: number, width = 4) {
  const origin = Number.parseInt(base, 16);
  return Number.isFinite(origin) ? `0x${(origin + index * width).toString(16)}` : `${base}+${index}`;
}

export function stepToFrame(step: Step, index: number): TraceFrame {
  const callStack = step.frames.map((frame) => frame.fn).filter((fn) => fn !== 'global');
  let depth = -1;
  const stackVars: StackVar[] = step.frames.flatMap((frame) => {
    if (frame.fn !== 'global') depth += 1;
    const frameDepth = frame.fn === 'global' ? -1 : depth;
    return frame.vars.map((variable) => ({
      frame: frame.fn,
      frame_depth: frameDepth,
      name: variable.name,
      type: variable.type,
      address: variable.addr,
      value: variable.value,
    }));
  });

  const nodes: FrameNode[] = step.heap.map((node) => {
    const pointers = node.links?.length ? node.links : node.next ? [{ field: 'next', target: node.next }] : [];
    return {
      id: node.addr,
      type: 'struct',
      region: 'heap',
      freed: false,
      fields: [
        { name: 'data', value: node.data, pointer: false, address: node.addr },
        ...pointers.map((link, i) => ({ name: link.field, value: link.target || '?', pointer: true, address: shift(node.addr, 8 + i * 8, 1) })),
      ],
    };
  });
  const ids = new Set(nodes.map((node) => node.id));
  for (const array of step.arrays ?? []) {
    if (ids.has(array.addr)) continue;
    ids.add(array.addr);
    nodes.push({
      id: array.addr,
      type: `int[${array.values.length}]`,
      region: 'stack',
      freed: false,
      label: array.name,
      fields: array.values.map((value, i) => ({ name: `[${i}]`, value, pointer: false, address: shift(array.addr, i) })),
    });
  }

  const edges: FrameEdge[] = [];
  for (const node of nodes) {
    for (const field of node.fields) {
      if (!field.pointer) continue;
      if (field.value === 'NULL') edges.push({ from: node.id, field: field.name, to: null });
      else if (isAddress(field.value) && ids.has(field.value)) edges.push({ from: node.id, field: field.name, to: field.value });
    }
  }

  return {
    step: index,
    line_number: step.line,
    event: 'assign',
    call_stack: callStack,
    stack_vars: stackVars,
    nodes,
    edges,
    cursors: (step.arrays ?? []).flatMap((array) => array.cursors.map((cursor) => ({ name: cursor.name, array: array.addr, index: cursor.index }))),
    stdout_delta: '',
    annotation: { title: step.title, explanation: step.detail },
  };
}

export type ProjectedFrame = TraceFrame & {
  /** 0-based index of this frame inside the full trace. */
  sourceIndex: number;
  /** 1-based pass / visit number for contiguous visits to the selected lines. */
  passIndex: number;
  /** Total number of passes through the selected range across the run. */
  totalPasses: number;
  /** 1-based step index inside the current pass. */
  stepInPass: number;
  /** Total number of steps inside the current pass. */
  passStepCount: number;
  /** Frame immediately preceding the start of this pass (or null if line 1 / index 0). */
  entryFrame: TraceFrame | null;
  /** Final frame of this pass. */
  exitFrame: TraceFrame;
  /** Variable and pointer mutations observed between entryFrame and exitFrame. */
  mutated: string[];
};

/** Computes the set of node ids reachable from `identifiers` within 1-hop pointer dereference. */
function resolveOneHopVisibility(frame: TraceFrame, identifiers: Set<string>): {
  visibleNodes: Set<string>;
  relevantVarKeys: Set<string>;
} {
  const owner = new Map<string, string>();
  for (const node of frame.nodes) {
    owner.set(node.id, node.id);
    for (const field of node.fields) {
      if (!owner.has(field.address)) owner.set(field.address, node.id);
    }
  }

  const relevantVarKeys = new Set<string>();
  const directNodes = new Set<string>();
  // The selection runs in the innermost frame: a same-named variable of a caller (main's `data`
  // while `createNode(data, ...)` runs) is someone else. Globals (depth -1) are always in scope.
  const innermost = Math.max(-1, ...frame.stack_vars.map((v) => v.frame_depth ?? 0));
  const inScope = (v: TraceFrame['stack_vars'][number]) => (v.frame_depth ?? 0) === innermost || (v.frame_depth ?? 0) < 0;
  const outOfScope = new Set(frame.stack_vars.filter((v) => !inScope(v)).map((v) => v.address));

  for (const v of frame.stack_vars) {
    if (!identifiers.has(v.name) || !inScope(v)) continue;
    relevantVarKeys.add(`${v.frame}:${v.frame_depth ?? 0}:${v.name}:${v.address}`);
    const target = owner.get(v.value);
    if (target) directNodes.add(target);
    const owned = owner.get(v.address);
    if (owned) directNodes.add(owned);
  }

  for (const node of frame.nodes) {
    if (node.label && identifiers.has(node.label) && !outOfScope.has(node.id)) {
      directNodes.add(node.id);
    }
  }

  for (const cursor of frame.cursors) {
    if (identifiers.has(cursor.name) && owner.has(cursor.array)) {
      directNodes.add(cursor.array);
    }
  }

  const visibleNodes = new Set<string>(directNodes);
  for (const edge of frame.edges) {
    if (edge.to && directNodes.has(edge.from)) {
      visibleNodes.add(edge.to);
    }
  }
  for (const nodeId of directNodes) {
    const node = frame.nodes.find((item) => item.id === nodeId);
    if (!node) continue;
    for (const field of node.fields) {
      if (!field.pointer || !isAddress(field.value)) continue;
      const target = owner.get(field.value);
      if (target) visibleNodes.add(target);
    }
  }

  return { visibleNodes, relevantVarKeys };
}

function applySelectionDimming(frame: TraceFrame, identifiers: Set<string>): TraceFrame {
  const { visibleNodes, relevantVarKeys } = resolveOneHopVisibility(frame, identifiers);
  return {
    ...frame,
    stack_vars: frame.stack_vars.map((v) => {
      const key = `${v.frame}:${v.frame_depth ?? 0}:${v.name}:${v.address}`;
      if (relevantVarKeys.has(key)) {
        const { dimmed: _ignored, ...rest } = v;
        return rest;
      }
      return { ...v, dimmed: true };
    }),
    nodes: frame.nodes.map((node) => {
      if (visibleNodes.has(node.id)) {
        const { dimmed: _ignored, ...rest } = node;
        return rest;
      }
      return { ...node, dimmed: true };
    }),
  };
}

/**
 * The debugger's focus: dims everything in the frame that the source line about to run does not
 * touch (its own variables, what they point at one hop away), so a program with many variables and
 * functions still shows only what the line is about.
 */
export function focusOnLine(frame: TraceFrame, lineText: string): TraceFrame {
  return applySelectionDimming(frame, extractCIdentifiers(lineText));
}

/** Dims a frame the way the selection's own frames are dimmed (for the steps between its passes). */
export function selectionDimmer(selectionRange: SelectionRange): (frame: TraceFrame) => TraceFrame {
  const identifiers = extractCIdentifiers(selectionRange.selectedText);
  return (frame) => applySelectionDimming(frame, identifiers);
}

/**
 * Projects a full execution trace onto a highlighted line selection:
 * 1. Filters frames whose `line_number` lies within `[startLine, endLine]`.
 * 2. Groups contiguous visits (and loop/recursion re-entries) into numbered passes.
 * 3. Attaches `entryFrame`/`exitFrame` snapshots and pass-level mutations.
 * 4. Marks stack variables and heap nodes outside the 1-hop dependency closure as `dimmed: true`.
 */
export function projectTraceToSelection(
  frames: TraceFrame[],
  selectionRange: SelectionRange,
): ProjectedFrame[] {
  const startLine = Math.min(selectionRange.startLine, selectionRange.endLine);
  const endLine = Math.max(selectionRange.startLine, selectionRange.endLine);
  const identifiers = extractCIdentifiers(selectionRange.selectedText);

  type RawPass = { indices: number[] };
  const passes: RawPass[] = [];

  let prevMatchedIdx = -2;
  let prevMatchedFrame: TraceFrame | null = null;

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    if (frame.line_number < startLine || frame.line_number > endLine) continue;

    const startsNewPass =
      passes.length === 0 ||
      i !== prevMatchedIdx + 1 ||
      (prevMatchedFrame !== null &&
        (frame.line_number < prevMatchedFrame.line_number ||
          frame.call_stack.length !== prevMatchedFrame.call_stack.length));

    if (startsNewPass) {
      passes.push({ indices: [i] });
    } else {
      passes[passes.length - 1].indices.push(i);
    }

    prevMatchedIdx = i;
    prevMatchedFrame = frame;
  }

  if (passes.length === 0) return [];

  const totalPasses = passes.length;
  const projected: ProjectedFrame[] = [];

  for (let p = 0; p < passes.length; p += 1) {
    const { indices } = passes[p];
    const firstIdx = indices[0];
    const lastIdx = indices[indices.length - 1];
    const entryFrame = firstIdx > 0 ? frames[firstIdx - 1] : null;
    const exitFrame = frames[lastIdx];
    const mutated = describePassChanges(exitFrame, entryFrame);

    for (let s = 0; s < indices.length; s += 1) {
      const sourceIndex = indices[s];
      const dimmedFrame = applySelectionDimming(frames[sourceIndex], identifiers);
      projected.push({
        ...dimmedFrame,
        sourceIndex,
        passIndex: p + 1,
        totalPasses,
        stepInPass: s + 1,
        passStepCount: indices.length,
        entryFrame,
        exitFrame,
        mutated,
      });
    }
  }

  return projected;
}
