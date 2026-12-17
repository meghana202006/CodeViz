import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PRESET_LIST, parseSampleFile } from '@/lib/presets';
import type { SamplePresetId } from '@/lib/types';
import { buildScenes, type StructureKind } from '@/src/renderer/scene';
import { buildCallTree } from '@/src/renderer/callTree';
import { stepToFrame } from '@/src/utils/stepFrames';

/**
 * Every generated sample (public/samples, from `python -m tracer.build_samples`) must parse and
 * be drawn as the structure it teaches, at every step, from the memory shape alone.
 */
const load = (id: SamplePresetId) => {
  const preset = parseSampleFile(id, JSON.parse(readFileSync(`public/samples/${id}.json`, 'utf8')));
  const frames = preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i));
  const kinds = buildScenes(frames, 'auto').map((scene) => new Set(scene.structures.map((item) => item.kind)));
  return { preset, kinds, every: new Set(kinds.flatMap((set) => [...set])) };
};

/** Kinds the sample must show at some step, and kinds it must never fall back to. */
const EXPECT: Record<SamplePresetId, { shows: StructureKind[]; never?: StructureKind[] }> = {
  'bubble-sort': { shows: ['array'] },
  'binary-search': { shows: ['array'] },
  dlist: { shows: ['dlist'], never: ['graph'] },
  'stack-array': { shows: ['stack'], never: ['array'] },
  'stack-list': { shows: ['stack'], never: ['list', 'graph'] },
  'queue-circular': { shows: ['queue'], never: ['array'] },
  'bst-inorder': { shows: ['tree'], never: ['graph', 'list'] },
  avl: { shows: ['tree'], never: ['graph', 'list'] },
  // A min-heap of tree pointers: the array keeps its trees under it, never a force graph.
  huffman: { shows: ['forest', 'tree'], never: ['graph', 'buckets', 'list'] },
  'graph-bfs': { shows: ['buckets', 'queue'] },
  'graph-matrix': { shows: ['matrix'] },
  'hash-table': { shows: ['buckets'] },
  // Pure recursion: nothing in memory but locals; the call tree draws it (see callTree.test.ts).
  factorial: { shows: [], never: ['graph'] },
  fibonacci: { shows: [], never: ['graph'] },
  hanoi: { shows: [], never: ['graph'] },
};

describe('generated samples', () => {
  const ids = PRESET_LIST.map((item) => item.id).filter((id): id is SamplePresetId => id in EXPECT);

  it('lists every generated sample in the picker', () => {
    expect(new Set(ids)).toEqual(new Set(Object.keys(EXPECT)));
  });

  it.each(ids)('%s is detected as the structure it teaches', (id) => {
    const { preset, every } = load(id);
    expect(preset.steps.length).toBeGreaterThan(5);
    if (preset.group === 'Recursion') {
      const frames = preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i));
      const tree = buildCallTree(frames);
      expect(tree.recursive, `${id} recurses`).toBe(true);
      expect(tree.nodes.filter((node) => node.parent !== null).every((node) => node.ret !== undefined), `${id} returns values`).toBe(true);
    }
    for (const kind of EXPECT[id].shows) expect(every, `${id} shows ${kind}`).toContain(kind);
    for (const kind of EXPECT[id].never ?? []) expect(every, `${id} never ${kind}`).not.toContain(kind);
  });

  it('keeps array stacks upright with a top index, and hides matrix rows', () => {
    const stack = parseSampleFile('stack-array', JSON.parse(readFileSync('public/samples/stack-array.json', 'utf8')));
    const frames = stack.steps.map((step, i) => step.frame ?? stepToFrame(step, i));
    const tops = buildScenes(frames, 'auto').flatMap((scene) => [...scene.boxes.values()].filter((box) => box.style === 'stack').map((box) => box.top));
    expect(tops).toContain(-1);
    expect(Math.max(...tops.map((top) => top ?? -1))).toBe(3);

    const matrix = load('graph-matrix');
    const frame = matrix.preset.steps.at(-2)!.frame!;
    const scene = buildScenes([frame], 'auto')[0];
    const drawn = frame.nodes.filter((node) => scene.boxes.has(node.id)).map((node) => node.label);
    expect(drawn).toContain('adj');
    expect(drawn.some((label) => label?.startsWith('adj.['))).toBe(false);
  });
});
