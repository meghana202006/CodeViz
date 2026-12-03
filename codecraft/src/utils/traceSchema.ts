import type { ArrayState, Frame, HeapLink, HeapNode, Step, Var } from '@/lib/types';

/**
 * Runtime validation for traces, whether they come from a bundled JSON file or
 * from /api/run-trace. A malformed step fails loudly with its index instead of
 * crashing a renderer later.
 */
export class TraceShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TraceShapeError';
  }
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown, where: string): string => {
  if (typeof value !== 'string') throw new TraceShapeError(`${where} must be a string`);
  return value;
};

function readVar(raw: unknown, where: string): Var {
  if (!isObject(raw)) throw new TraceShapeError(`${where} is not an object`);
  return { name: str(raw.name, `${where}.name`), type: str(raw.type, `${where}.type`), value: str(raw.value, `${where}.value`), addr: str(raw.addr, `${where}.addr`) };
}

function readFrame(raw: unknown, where: string): Frame {
  if (!isObject(raw) || !Array.isArray(raw.vars)) throw new TraceShapeError(`${where} needs fn and vars`);
  return { fn: str(raw.fn, `${where}.fn`), vars: raw.vars.map((item, i) => readVar(item, `${where}.vars[${i}]`)) };
}

function readLink(raw: unknown, where: string): HeapLink {
  if (!isObject(raw)) throw new TraceShapeError(`${where} is not an object`);
  return { field: str(raw.field, `${where}.field`), target: str(raw.target, `${where}.target`) };
}

function readHeap(raw: unknown, where: string): HeapNode {
  if (!isObject(raw)) throw new TraceShapeError(`${where} is not an object`);
  const node: HeapNode = {
    addr: str(raw.addr, `${where}.addr`),
    data: str(raw.data ?? '?', `${where}.data`),
    next: str(raw.next ?? '', `${where}.next`),
  };
  if (Array.isArray(raw.links)) node.links = raw.links.map((item, i) => readLink(item, `${where}.links[${i}]`));
  return node;
}

function readArray(raw: unknown, where: string): ArrayState {
  if (!isObject(raw) || !Array.isArray(raw.values)) throw new TraceShapeError(`${where} needs values`);
  const cursors = Array.isArray(raw.cursors) ? raw.cursors : [];
  return {
    name: str(raw.name, `${where}.name`),
    addr: str(raw.addr, `${where}.addr`),
    values: raw.values.map((item, i) => str(item, `${where}.values[${i}]`)),
    cursors: cursors.map((item, i) => {
      if (!isObject(item) || typeof item.index !== 'number') throw new TraceShapeError(`${where}.cursors[${i}] needs a numeric index`);
      return { name: str(item.name, `${where}.cursors[${i}].name`), index: item.index };
    }),
  };
}

function readStep(raw: unknown, index: number): Step {
  const where = `step ${index + 1}`;
  if (!isObject(raw)) throw new TraceShapeError(`${where} is not an object`);
  if (typeof raw.line !== 'number' || raw.line < 1) throw new TraceShapeError(`${where}.line must be a positive number`);
  if (!Array.isArray(raw.frames) || !Array.isArray(raw.heap)) throw new TraceShapeError(`${where} needs frames and heap arrays`);
  const step: Step = {
    line: raw.line,
    title: str(raw.title ?? `Line ${raw.line}`, `${where}.title`),
    detail: str(raw.detail ?? '', `${where}.detail`),
    frames: raw.frames.map((item, i) => readFrame(item, `${where}.frames[${i}]`)),
    heap: raw.heap.map((item, i) => readHeap(item, `${where}.heap[${i}]`)),
    out: Array.isArray(raw.out) ? raw.out.map((item, i) => str(item, `${where}.out[${i}]`)) : [],
  };
  if (raw.err !== undefined) step.err = str(raw.err, `${where}.err`);
  if (raw.active !== undefined && raw.active !== null) step.active = str(raw.active, `${where}.active`);
  if (raw.hint !== undefined && raw.hint !== null) step.hint = str(raw.hint, `${where}.hint`);
  if (typeof raw.checkpoint === 'string') step.checkpoint = raw.checkpoint;
  if (raw.needsInput === true) step.needsInput = true;
  if (Array.isArray(raw.arrays)) step.arrays = raw.arrays.map((item, i) => readArray(item, `${where}.arrays[${i}]`));
  return step;
}

export function parseSteps(raw: unknown): Step[] {
  if (!Array.isArray(raw)) throw new TraceShapeError('trace must be an array of steps');
  return raw.map(readStep);
}

export type TraceFile = { version: 1; fileName: string; source: string; steps: Step[] };

/** A bundled sample: `{ version: 1, file_name, source, steps }`. */
export function parseTraceFile(raw: unknown): TraceFile {
  if (!isObject(raw) || raw.version !== 1) throw new TraceShapeError('trace file must have version 1');
  const steps = parseSteps(raw.steps);
  if (steps.length === 0) throw new TraceShapeError('trace file has no steps');
  return { version: 1, fileName: str(raw.file_name, 'file_name'), source: str(raw.source, 'source'), steps };
}
