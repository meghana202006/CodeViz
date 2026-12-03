import type { Step } from '@/lib/types';
import type { FrameEdge, FrameNode, StackVar, TraceFrame } from '@/lib/trace';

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
