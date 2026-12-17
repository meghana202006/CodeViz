import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FrameNode, TraceFrame } from '@/lib/trace';
import { parseSampleFile } from '@/lib/presets';
import { buildScenes, isBinaryNode, type Scene } from '@/src/renderer/scene';
import { stepToFrame } from '@/src/utils/stepFrames';

const tree = (id: string, key: string, left = 'NULL', right = 'NULL'): FrameNode => ({
  id, type: 'struct Node', region: 'heap', freed: false,
  fields: [
    { name: 'freq', value: key, pointer: false, address: id },
    { name: 'left', value: left, pointer: true, address: `${id}+8` },
    { name: 'right', value: right, pointer: true, address: `${id}+16` },
  ],
});
const slots = (id: string, values: string[], label?: string): FrameNode => ({
  id, type: 'Node *[]', region: label ? 'stack' : 'heap', freed: false, ...(label ? { label } : {}),
  fields: values.map((value, i) => ({ name: `[${i}]`, value, pointer: true, address: `${id}+${i * 8}` })),
});
const header = (id: string, size: number, array: string): FrameNode => ({
  id, type: 'struct MinHeap', region: 'heap', freed: false,
  fields: [
    { name: 'size', value: String(size), pointer: false, address: id },
    { name: 'capacity', value: '6', pointer: false, address: `${id}+4` },
    { name: 'array', value: array, pointer: true, address: `${id}+8` },
  ],
});
/** Edges from every pointer field to the node it holds, as the tracer emits them. */
const frameOf = (nodes: FrameNode[]): TraceFrame => {
  const ids = new Set(nodes.map((node) => node.id));
  return {
    step: 0, line_number: 1, event: 'assign', call_stack: ['main'], stack_vars: [], nodes, cursors: [], stdout_delta: '',
    edges: nodes.flatMap((node) => node.fields.filter((field) => field.pointer && (field.value === 'NULL' || ids.has(field.value)))
      .map((field) => ({ from: node.id, field: field.name, to: field.value === 'NULL' ? null : field.value }))),
  };
};
const only = (nodes: FrameNode[]): Scene => buildScenes([frameOf(nodes)], 'auto')[0];
const kindOf = (scene: Scene, id: string) => scene.structures[scene.boxes.get(id)!.structure].kind;

describe('arrays whose slots hold trees', () => {
  const a = tree('0x8100', '5');
  const b = tree('0x8200', '9');
  const c = tree('0x8300', '12');

  it('draws an array of leaf nodes as a forest of circles under it, in slot order (not as bucket cards)', () => {
    const scene = only([slots('0x8000', [a.id, b.id, '?', '?']), a, b]);
    expect(kindOf(scene, '0x8000')).toBe('forest');
    const array = scene.boxes.get('0x8000')!;
    for (const id of [a.id, b.id]) {
      expect(scene.boxes.get(id)!.style).toBe('tree');
      expect(scene.boxes.get(id)!.y).toBeGreaterThan(array.y + array.h);
    }
    expect(scene.boxes.get(a.id)!.x).toBeLessThan(scene.boxes.get(b.id)!.x);
  });

  it('hangs a merged tree whole under its slot, beside the next slot\'s tree', () => {
    const top = tree('0x8400', '14', a.id, b.id);
    const scene = only([slots('0x8000', [top.id, c.id, '?', '?']), top, a, b, c]);
    expect(kindOf(scene, top.id)).toBe('forest');
    const box = (id: string) => scene.boxes.get(id)!;
    expect(box(a.id).y).toBeGreaterThan(box(top.id).y);
    expect(box(a.id).x).toBeLessThan(box(top.id).x);
    expect(box(b.id).x).toBeGreaterThan(box(top.id).x);
    expect(Math.max(box(a.id).x, box(b.id).x, box(top.id).x)).toBeLessThan(box(c.id).x);
  });

  it('puts the struct that owns the array (`mh`) right above it, in the same structure', () => {
    const scene = only([header('0x7000', 2, '0x8000'), slots('0x8000', [a.id, b.id, '?', '?']), a, b]);
    const mh = scene.boxes.get('0x7000')!;
    const array = scene.boxes.get('0x8000')!;
    expect(mh.structure).toBe(array.structure);
    expect(kindOf(scene, '0x8000')).toBe('forest');
    expect(mh.x).toBe(array.x);
    expect(mh.y + mh.h).toBeLessThan(array.y);
  });

  it('a second array holding the same nodes only references them (each array keeps its own row, no graph)', () => {
    const heap = slots('0x8000', [a.id, b.id, '?', '?']);
    const leaves = slots('0x7ffd0', [b.id, a.id, c.id], 'leaves');
    const scene = only([heap, leaves, a, b, c]);
    expect(scene.structures.map((item) => item.kind)).not.toContain('graph');
    expect(scene.boxes.get(a.id)!.structure).toBe(scene.boxes.get(heap.id)!.structure);
    expect(scene.boxes.get(b.id)!.structure).toBe(scene.boxes.get(heap.id)!.structure);
    // c is held only by `leaves`: it is that array's tree.
    expect(scene.boxes.get(c.id)!.structure).toBe(scene.boxes.get(leaves.id)!.structure);
  });

  it('an array slot pointing at a child node is a reference, so the tree stays a tree', () => {
    const left = tree('0x8500', '3');
    const root = tree('0x8600', '8', left.id);
    const scene = only([root, left, slots('0x7ffd0', [left.id], 'path')]);
    expect(kindOf(scene, root.id)).toBe('tree');
    expect(kindOf(scene, '0x7ffd0')).toBe('array');
  });
});

describe('one shape per node', () => {
  it('draws a binary node as a circle even inside a force-directed graph', () => {
    const t = tree('0x8100', '5');
    const other: FrameNode = {
      id: '0x8200', type: 'struct Item', region: 'heap', freed: false,
      fields: [{ name: 'a', value: t.id, pointer: true, address: '0x8200' }, { name: 'b', value: t.id, pointer: true, address: '0x8208' }],
    };
    const scene = only([other, t, { ...tree('0x8300', '7'), fields: tree('0x8300', '7').fields.map((field) => (field.name === 'left' ? { ...field, value: other.id } : field)) }]);
    expect(kindOf(scene, t.id)).toBe('graph');
    expect(scene.boxes.get(t.id)!.style).toBe('tree');
    expect(scene.boxes.get(other.id)!.style).toBe('struct');
  });
});

describe('the Huffman sample', () => {
  const preset = parseSampleFile('huffman', JSON.parse(readFileSync('public/samples/huffman.json', 'utf8')));
  const frames = preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i));
  const scenes = buildScenes(frames, 'auto');

  it('draws every tree node as a circle at every step, and never falls back to a graph', () => {
    scenes.forEach((scene, k) => {
      expect(scene.structures.map((item) => item.kind), `step ${k}`).not.toContain('graph');
      for (const node of frames[k].nodes) {
        const box = scene.boxes.get(node.id);
        if (box && isBinaryNode(node)) expect(box.style, `step ${k}: ${node.id}`).toBe('tree');
      }
    });
  });

  it('keeps `mh` on top of its array whenever both are drawn', () => {
    let seen = 0;
    scenes.forEach((scene, k) => {
      const mh = frames[k].nodes.find((node) => node.type.includes('MinHeap'));
      const array = mh && frames[k].edges.find((edge) => edge.from === mh.id && edge.field === 'array')?.to;
      if (!mh || !array || !scene.boxes.has(mh.id) || !scene.boxes.has(array)) return;
      seen += 1;
      expect(scene.boxes.get(mh.id)!.structure, `step ${k}`).toBe(scene.boxes.get(array)!.structure);
      expect(scene.boxes.get(mh.id)!.y + scene.boxes.get(mh.id)!.h, `step ${k}`).toBeLessThan(scene.boxes.get(array)!.y);
    });
    expect(seen).toBeGreaterThan(100);
  });

  it('ends with the whole code tree drawn as one tree', () => {
    const last = scenes[scenes.length - 1];
    const binary = frames[frames.length - 1].nodes.filter(isBinaryNode).map((node) => node.id);
    expect(binary).toHaveLength(7); // 4 leaves + 3 merges
    const trees = last.structures.filter((item) => item.kind === 'tree');
    expect(trees.some((item) => binary.every((id) => item.ids.includes(id)))).toBe(true);
  });
});
