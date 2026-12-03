/**
 * Canonical address-keyed execution frame, produced by the Phase 2 tracer
 * (tracer/trace/serialize.py). Every heap/stack object is a node whose id is
 * its (virtual) address; pointers are directed edges between node ids.
 */

export type TraceEvent =
  | 'call' | 'return' | 'declare' | 'assign' | 'alloc' | 'free' | 'branch' | 'loop' | 'io' | 'fault';

export type FrameField = { name: string; value: string; pointer: boolean; address: string };

export type FrameNode = {
  id: string;
  type: string;
  region: 'heap' | 'stack' | 'global';
  freed: boolean;
  /** Variable name for stack/global aggregates (arrays, structs). */
  label?: string;
  size?: number;
  fields: FrameField[];
};

export type FrameEdge = { from: string; field: string; to: string | null };

export type StackVar = {
  frame: string;
  /** Index into call_stack, -1 for globals. */
  frame_depth?: number;
  name: string;
  type: string;
  address: string;
  value: string;
};

export type IndexCursor = { name: string; array: string; index: number };

export type TraceFrame = {
  step: number;
  line_number: number;
  event: TraceEvent | string;
  call_stack: string[];
  stack_vars: StackVar[];
  nodes: FrameNode[];
  edges: FrameEdge[];
  cursors: IndexCursor[];
  stdout_delta: string;
  checkpoint_tag?: string;
  /** On a `return` frame: the value the returning call hands back (e.g. "3", "0x8000"). */
  return_value?: string;
  issue?: { kind: string; line: number };
  annotation?: { title: string; explanation: string };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Light structural validation: drops frames that cannot be rendered instead of
 * crashing the canvas. Returns null when the payload is not a frame list at all.
 */
export function parseFrames(raw: unknown): TraceFrame[] | null {
  if (!Array.isArray(raw)) return null;
  const frames: TraceFrame[] = [];
  for (const item of raw) {
    if (!isObject(item) || !Array.isArray(item.nodes) || !Array.isArray(item.edges) || !Array.isArray(item.stack_vars)) return null;
    const nodes = (item.nodes as unknown[]).filter(
      (node): node is FrameNode => isObject(node) && typeof node.id === 'string' && Array.isArray(node.fields),
    );
    const ids = new Set(nodes.map((node) => node.id));
    const edges = (item.edges as unknown[]).filter(
      (edge): edge is FrameEdge => isObject(edge) && typeof edge.from === 'string' && ids.has(edge.from)
        && (edge.to === null || (typeof edge.to === 'string' && ids.has(edge.to))),
    );
    frames.push({
      step: typeof item.step === 'number' ? item.step : frames.length,
      line_number: typeof item.line_number === 'number' ? item.line_number : 1,
      event: typeof item.event === 'string' ? item.event : 'assign',
      call_stack: Array.isArray(item.call_stack) ? (item.call_stack as string[]) : [],
      stack_vars: item.stack_vars as StackVar[],
      nodes,
      edges,
      cursors: Array.isArray(item.cursors) ? (item.cursors as IndexCursor[]) : [],
      stdout_delta: typeof item.stdout_delta === 'string' ? item.stdout_delta : '',
      checkpoint_tag: typeof item.checkpoint_tag === 'string' ? item.checkpoint_tag : undefined,
      return_value: typeof item.return_value === 'string' ? item.return_value : undefined,
      issue: isObject(item.issue) ? (item.issue as TraceFrame['issue']) : undefined,
      annotation: isObject(item.annotation) ? (item.annotation as TraceFrame['annotation']) : undefined,
    });
  }
  return frames;
}
