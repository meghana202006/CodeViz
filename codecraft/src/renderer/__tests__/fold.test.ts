import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFrames, type FrameNode, type TraceFrame } from '@/lib/trace';
import { parseSampleFile } from '@/lib/presets';
import type { SamplePresetId } from '@/lib/types';
import { CELL_W, FOLD_MIN, STACK_CELL_H, foldStart, isDeadCell, sizeOf, socketOf } from '@/src/renderer/geometry';
import { buildScenes } from '@/src/renderer/scene';
import { stepToFrame } from '@/src/utils/stepFrames';
import heapUsed from './fixtures/heap_used.frames.json';

const cells = (values: string[], used?: number): FrameNode => ({
  id: '0x9000', type: 'Node *[]', region: 'heap', freed: false, ...(used === undefined ? {} : { used }),
  fields: values.map((value, i) => ({ name: `[${i}]`, value, pointer: true, address: `0x${(0x9000 + i * 8).toString(16)}` })),
});

describe('unused cells', () => {
  it('folds a trailing run of never-written or past-count cells, if it is long enough', () => {
    expect(foldStart(cells(['0x10', '?', '?', '?']))).toBe(1);
    expect(foldStart(cells(['0x10', '0x20', '?', '?']))).toBeUndefined(); // 2 < FOLD_MIN
    expect(FOLD_MIN).toBe(3);
    // Past the count: stale values count as unused too.
    const heap = cells(['0x10', '0x20', '0x30', '0x40', '?'], 1);
    expect(isDeadCell(heap, 0)).toBe(false);
    expect(isDeadCell(heap, 1)).toBe(true);
    expect(foldStart(heap)).toBe(1);
    // A cursor keeps its cell (and the ones before it) in view.
    expect(foldStart(heap, 1)).toBe(2);
    expect(foldStart(heap, 2)).toBeUndefined(); // only [3], [4] left: too short to fold
    // Everything unused folds into the chip alone.
    expect(foldStart(cells(['?', '?', '?']))).toBe(0);
  });

  it('sizes a folded array as its shown cells plus one chip, and sends folded sockets to the chip', () => {
    const heap = cells(['0x10', '?', '?', '?', '?']);
    expect(sizeOf(heap, 'cells').w).toBe(5 * CELL_W);
    expect(sizeOf(heap, 'cells', CELL_W, 1).w).toBe(2 * CELL_W);
    expect(socketOf(heap, 'cells', '[3]', CELL_W, 1).at.x).toBe(socketOf(heap, 'cells', '[1]', CELL_W, 1).at.x);
    expect(socketOf(heap, 'cells', '[0]', CELL_W, 1).at.x).toBe(CELL_W / 2);
  });
});

describe('fold stability', () => {
  const frameOf = (node: FrameNode): TraceFrame => ({
    step: 0, line_number: 1, event: 'assign', call_stack: ['main'], stack_vars: [], nodes: [node], edges: [], cursors: [], stdout_delta: '',
  });
  const ints = (values: string[]) => ({ ...cells(values), fields: cells(values).fields.map((field) => ({ ...field, pointer: false })) });

  it('does not flash a chip for one step before an array literal fills every cell', () => {
    const frames = [frameOf(ints(['?', '?', '?', '?'])), frameOf(ints(['1', '2', '3', '4']))];
    expect(buildScenes(frames, 'auto').map((scene) => scene.boxes.get('0x9000')!.fold)).toEqual([undefined, undefined]);
  });

  it('keeps the chip while a buffer fills one cell at a time', () => {
    const frames = [['?', '?', '?', '?', '?'], ['1', '?', '?', '?', '?'], ['1', '2', '?', '?', '?'], ['1', '2', '3', '?', '?']].map((values) => frameOf(ints(values)));
    expect(buildScenes(frames, 'auto').map((scene) => scene.boxes.get('0x9000')!.fold)).toEqual([0, 1, undefined, undefined]);
  });
});

describe('arrays with a live count (tracer `used`)', () => {
  const frames = parseFrames(heapUsed)!;
  const k = frames.length - 2; // before main returns
  const last = frames[k];
  const heapArray = last.nodes.find((node) => node.region === 'heap' && node.fields.length === 5)!;
  const items = last.nodes.find((node) => node.label === 'bag.items')!;
  const stale = last.edges.find((edge) => edge.from === heapArray.id && edge.field === '[2]')!.to!;

  it('draws [0, used) and folds the stale and never-written rest', () => {
    const scene = buildScenes(frames, 'auto')[k];
    expect(heapArray.used).toBe(2);
    expect(scene.boxes.get(heapArray.id)!.fold).toBe(2);
    expect(scene.boxes.get(heapArray.id)!.w).toBe(3 * CELL_W);
    expect(scene.boxes.get(items.id)!.fold).toBe(2); // 6 cells, count 2: raw stack garbage past it
  });

  it('a stale pointer past the count does not pull its target into the structure', () => {
    const scene = buildScenes(frames, 'auto')[k];
    const holder = scene.structures.find((item) => item.ids.includes(heapArray.id))!;
    expect(holder.ids).not.toContain(stale);
    const live = last.edges.filter((edge) => edge.from === heapArray.id && edge.to && ['[0]', '[1]'].includes(edge.field)).map((edge) => edge.to);
    for (const id of live) expect(holder.ids).toContain(id);
  });

  it('an unfolded array draws every cell', () => {
    const scene = buildScenes(frames, 'auto', { expanded: new Set([heapArray.id]) })[k];
    expect(scene.boxes.get(heapArray.id)!.fold).toBeUndefined();
    expect(scene.boxes.get(heapArray.id)!.w).toBe(5 * CELL_W);
    expect(scene.boxes.get(items.id)!.fold).toBe(2);
  });
});

describe('folding in every real trace and sample', () => {
  const fixtures = readdirSync('src/renderer/__tests__/fixtures').map((file) => [file, parseFrames(JSON.parse(readFileSync(`src/renderer/__tests__/fixtures/${file}`, 'utf8')))!] as const);
  const samples = readdirSync('public/samples').map((file) => {
    const preset = parseSampleFile(file.replace(/\.json$/, '') as SamplePresetId, JSON.parse(readFileSync(`public/samples/${file}`, 'utf8')));
    return [file, preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i))] as const;
  });

  it('never folds a matrix, folds a stack or queue the same way at every step, and never hides a cursor', () => {
    for (const [name, frames] of [...fixtures, ...samples] as (readonly [string, TraceFrame[]])[]) {
      const stackish = new Set(frames.flatMap((frame) => frame.cursors.filter((cursor) => ['top', 'sp', 'front', 'rear'].includes(cursor.name)).map((cursor) => cursor.array)));
      const stackFold = new Map<string, number | undefined>();
      buildScenes(frames, 'auto').forEach((scene, k) => {
        scene.boxes.forEach((box) => {
          if (stackish.has(box.id)) {
            if (!stackFold.has(box.id)) stackFold.set(box.id, box.fold);
            expect(box.fold, `${name} step ${k}: ${box.id} fold moved`).toBe(stackFold.get(box.id));
            const node = frames[k].nodes.find((item) => item.id === box.id)!;
            if (box.fold !== undefined) {
              node.fields.slice(box.fold).forEach((field) => expect(['?', '0', String.raw`'\0'`],`${name} step ${k}: ${box.id} hides a value`).toContain(field.value));
            }
          }
          if (box.fold === undefined) return;
          expect(box.kind, `${name} step ${k}`).not.toBe('matrix');
          for (const cursor of frames[k].cursors.filter((item) => item.array === box.id && item.index < frames[k].nodes.find((node) => node.id === box.id)!.fields.length)) {
            expect(cursor.index, `${name} step ${k}: cursor ${cursor.name} folded`).toBeLessThan(box.fold);
          }
        });
      });
    }
  });
});

describe('char arrays', () => {
  const chars = (values: string[], type = `char[${values.length}]`): FrameNode => ({
    id: '0x4000', type, region: 'global', freed: false,
    fields: values.map((value, i) => ({ name: `[${i}]`, value, pointer: false, address: `0x${(0x4000 + i).toString(16)}` })),
  });

  it('folds the zero bytes after the string and keeps its terminator in view', () => {
    expect(foldStart(chars(["'a'", "'b'", '0', '0', '0', '0']))).toBe(3);
    expect(foldStart(chars(['0', '0', '0', '0', '0']))).toBe(1); // an empty buffer: just the terminator
    const nul = String.raw`'\0'`;
    expect(foldStart(chars(["'h'", "'i'", nul, nul, nul, nul]))).toBe(3);
    expect(foldStart(chars(["'a'", "'b'", '0', '0', '0']))).toBeUndefined(); // only 2 after the terminator
  });

  it('keeps zeros in int arrays and the digit character zero', () => {
    expect(foldStart(chars(['1', '0', '0', '0', '0'], 'int[5]'))).toBeUndefined();
    expect(foldStart(chars(["'a'", "'0'", "'0'", "'0'", "'0'"]))).toBeUndefined();
    expect(foldStart(chars(["'a'", "'b'", '0', '0', '0', '0'], 'unsigned char[6]'))).toBe(3);
  });
});

describe('array stacks', () => {
  // `char stack[10]` (zeroed global) where `top` reaches 2: cells 3..9 are never used.
  const frame = (step: number, values: string[], top: number): TraceFrame => ({
    step, line_number: step + 1, event: 'assign', call_stack: ['main'], stack_vars: [], edges: [], stdout_delta: '',
    nodes: [{
      id: '0x4000', type: 'char[10]', region: 'global', freed: false, label: 'stack',
      fields: values.map((value, i) => ({ name: `[${i}]`, value, pointer: false, address: `0x${(0x4000 + i).toString(16)}` })),
    }],
    cursors: [{ name: 'top', array: '0x4000', index: top }],
  });
  const zeros = Array.from({ length: 10 }, () => '0');
  const with_ = (...head: string[]) => [...head, ...zeros.slice(head.length)];
  const frames = [
    frame(0, zeros, -1),
    frame(1, with_("'+'"), 0),
    frame(2, with_("'+'", "'*'", "'('"), 2),
    frame(3, with_("'+'", "'*'", "'('"), 0),
  ];

  it('folds the cells above the highest one the run reaches, the same at every step', () => {
    const boxes = buildScenes(frames, 'auto').map((scene) => scene.boxes.get('0x4000')!);
    expect(boxes.map((box) => box.style)).toEqual(['stack', 'stack', 'stack', 'stack']);
    expect(boxes.map((box) => box.fold)).toEqual([3, 3, 3, 3]);
    // Three cells plus the chip, at every step: the stack never changes height.
    expect(new Set(boxes.map((box) => box.h)).size).toBe(1);
    expect(boxes[0].h - sizeOf(frames[0].nodes[0], 'stack').h).toBe(-6 * STACK_CELL_H);
  });

  it('unfolds on request and offers to fold back', () => {
    const box = buildScenes(frames, 'auto', { expanded: new Set(['0x4000']) })[2].boxes.get('0x4000')!;
    expect(box.fold).toBeUndefined();
    expect(box.refold).toBe(true);
  });

  it('does not fold a stack the run fills', () => {
    const full = [frame(0, zeros, -1), frame(1, with_(...zeros.map(() => "'x'")), 9)];
    expect(buildScenes(full, 'auto').map((scene) => scene.boxes.get('0x4000')!.fold)).toEqual([undefined, undefined]);
  });
});
