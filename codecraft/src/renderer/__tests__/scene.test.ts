import { describe, expect, it } from 'vitest';
import { parseFrames, type FrameNode, type TraceFrame } from '@/lib/trace';
import { buildScenes, type Box, type Scene } from '@/src/renderer/scene';
import avl from './fixtures/avl_insert.frames.json';
import arraySearch from './fixtures/array_search.frames.json';
import bst from './fixtures/bst_insert.frames.json';
import graph from './fixtures/graph_adjacency.frames.json';
import queue from './fixtures/queue_circular.frames.json';
import reverse from './fixtures/list_reverse.frames.json';

/* ---------------------------------------------------------------- helpers */

const load = (raw: unknown): TraceFrame[] => {
  const frames = parseFrames(raw);
  if (!frames) throw new Error('fixture is not a frame list');
  return frames;
};

let addr = 0x9000;
const node = (fields: [string, string, boolean][], extra: Partial<FrameNode> = {}): FrameNode => {
  const id = `0x${(addr += 0x40).toString(16)}`;
  return { id, type: 'struct Node', region: 'heap', freed: false, fields: fields.map(([name, value, pointer], i) => ({ name, value, pointer, address: `0x${(addr + i * 8).toString(16)}` })), ...extra };
};

function frameOf(nodes: FrameNode[], stackVars: TraceFrame['stack_vars'] = []): TraceFrame {
  const ids = new Set(nodes.map((n) => n.id));
  const edges = nodes.flatMap((n) => n.fields.filter((f) => f.pointer).map((f) => ({
    from: n.id, field: f.name, to: f.value === 'NULL' ? null : ids.has(f.value) ? f.value : null,
  })));
  return { step: 0, line_number: 1, event: 'assign', call_stack: ['main'], stack_vars: stackVars, nodes, edges, cursors: [], stdout_delta: '' };
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function assertNoOverlap(scene: Scene) {
  const boxes = [...scene.boxes.values()];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      expect(overlaps(boxes[i], boxes[j]), `${boxes[i].id} overlaps ${boxes[j].id}`).toBe(false);
    }
  }
}

const kinds = (scene: Scene) => scene.structures.map((s) => s.kind);
const keyOf = (frame: TraceFrame, id: string) => frame.nodes.find((n) => n.id === id)?.fields.find((f) => !f.pointer)?.value;

/* ---------------------------------------------------------------- classification */

describe('structure detection', () => {
  it('recognises a contiguous array', () => {
    const scenes = buildScenes(load(arraySearch), 'auto');
    expect(kinds(scenes[scenes.length - 2])).toContain('array');
  });

  it('recognises a singly linked list and lays it out left to right in list order', () => {
    const frames = load(reverse);
    const last = frames.length - 2;
    const scene = buildScenes(frames, 'auto')[last];
    expect(kinds(scene)).toEqual(['list']);
    const order = [...scene.boxes.values()].sort((a, b) => a.x - b.x).map((b) => keyOf(frames[last], b.id));
    expect(order).toEqual(['30', '20', '10']);
  });

  it('recognises a doubly linked list', () => {
    const a = node([['data', '1', false], ['prev', 'NULL', true], ['next', 'NULL', true]]);
    const b = node([['data', '2', false], ['prev', a.id, true], ['next', 'NULL', true]]);
    a.fields[2].value = b.id;
    expect(kinds(buildScenes([frameOf([a, b])], 'auto')[0])).toEqual(['dlist']);
  });

  it('recognises a binary tree', () => {
    const scenes = buildScenes(load(bst), 'auto');
    expect(kinds(scenes[scenes.length - 2])).toContain('tree');
  });

  it('keeps a degenerate left/right chain a tree (AVL before rotating)', () => {
    const frames = load(avl);
    const checkpoint = frames.findIndex((f) => f.checkpoint_tag?.startsWith('avl_imbalance'));
    expect(kinds(buildScenes(frames, 'auto')[checkpoint])).toEqual(['tree']);
  });

  it('recognises an adjacency list as an array of lists', () => {
    const scenes = buildScenes(load(graph), 'auto');
    expect(kinds(scenes[scenes.length - 2])).toContain('buckets');
  });

  it('falls back to a graph for cycles that are not a list', () => {
    const a = node([['v', '1', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
    const b = node([['v', '2', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
    const c = node([['v', '3', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
    a.fields[1].value = b.id; a.fields[2].value = c.id;
    b.fields[1].value = c.id; c.fields[1].value = a.id;
    expect(kinds(buildScenes([frameOf([a, b, c])], 'auto')[0])).toEqual(['graph']);
  });

  it('Graph mode forces force-directed layout for multi-node structures', () => {
    const scenes = buildScenes(load(bst), 'graph');
    expect(kinds(scenes[scenes.length - 2])).toContain('graph');
  });
});

/* ---------------------------------------------------------------- layouts */

describe('Reingold–Tilford tree layout', () => {
  const frames = load(bst);
  const index = frames.length - 2;
  const scene = buildScenes(frames, 'auto')[index];
  const frame = frames[index];
  const byKey = new Map([...scene.boxes.values()].map((b) => [keyOf(frame, b.id), b]));
  const cx = (b: Box) => b.x + b.w / 2;

  it('never overlaps nodes', () => assertNoOverlap(scene));

  it('keeps BST order left to right and puts children below parents', () => {
    const inorder = ['20', '30', '40', '50', '70'].map((k) => cx(byKey.get(k)!));
    expect([...inorder].sort((a, b) => a - b)).toEqual(inorder);
    expect(byKey.get('30')!.y).toBeGreaterThan(byKey.get('50')!.y);
    expect(byKey.get('20')!.y).toBeGreaterThan(byKey.get('30')!.y);
  });

  it('centres a parent over its two children', () => {
    expect(cx(byKey.get('30')!)).toBeCloseTo((cx(byKey.get('20')!) + cx(byKey.get('40')!)) / 2, 5);
  });
});

describe('AVL rotation', () => {
  const frames = load(avl);
  const scenes = buildScenes(frames, 'auto');

  it('draws every AVL node as a tree node on every step, even while detached mid-rotation', () => {
    scenes.forEach((scene) => {
      scene.boxes.forEach((box, id) => {
        const node = frames[scenes.indexOf(scene)].nodes.find((n) => n.id === id)!;
        if (node.region === 'heap' && !node.freed) expect(box.style).toBe('tree');
      });
    });
  });

  it('keeps node identity across the rotation so nodes can glide', () => {
    const before = frames.findIndex((f) => f.checkpoint_tag?.startsWith('avl_imbalance'));
    expect(before).toBeGreaterThan(0);
    const after = frames.length - 2;
    const idsBefore = new Set(frames[before].nodes.filter((n) => n.region === 'heap').map((n) => n.id));
    const idsAfter = new Set(frames[after].nodes.filter((n) => n.region === 'heap').map((n) => n.id));
    expect(idsAfter).toEqual(idsBefore);
    // 10 was the root before and is a child after: same address, new position.
    const ten = frames[after].nodes.find((n) => keyOf(frames[after], n.id) === '10')!.id;
    expect(scenes[after].boxes.get(ten)!.y).toBeGreaterThan(scenes[before].boxes.get(ten)!.y);
  });

  it('places the new root above both children after rotating', () => {
    const after = frames.length - 2;
    const byKey = new Map([...scenes[after].boxes.values()].map((b) => [keyOf(frames[after], b.id), b]));
    expect(byKey.get('20')!.y).toBeLessThan(byKey.get('10')!.y);
    expect(byKey.get('20')!.y).toBeLessThan(byKey.get('30')!.y);
    assertNoOverlap(scenes[after]);
  });
});

describe('force-directed graph layout', () => {
  const a = node([['v', '1', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
  const b = node([['v', '2', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
  const c = node([['v', '3', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
  const d = node([['v', '4', false], ['x', 'NULL', true], ['y', 'NULL', true]]);
  a.fields[1].value = b.id; a.fields[2].value = c.id;
  b.fields[1].value = c.id; c.fields[1].value = d.id; d.fields[1].value = a.id; d.fields[2].value = b.id;
  const frame = frameOf([a, b, c, d]);

  it('separates every node', () => assertNoOverlap(buildScenes([frame], 'auto')[0]));

  it('is deterministic', () => {
    const one = [...buildScenes([frame], 'auto')[0].boxes.values()];
    const two = [...buildScenes([frame], 'auto')[0].boxes.values()];
    expect(two).toEqual(one);
  });
});

describe('whole-trace fold', () => {
  it('produces one scene per frame with no overlaps for every real trace', () => {
    for (const raw of [avl, arraySearch, bst, graph, queue, reverse]) {
      const frames = load(raw);
      const scenes = buildScenes(frames, 'auto');
      expect(scenes).toHaveLength(frames.length);
      scenes.forEach(assertNoOverlap);
    }
  });

  it('is a pure function of the trace (scrubbing gives the same picture)', () => {
    const frames = load(graph);
    const first = buildScenes(frames, 'auto').map((s) => [...s.boxes.values()]);
    const second = buildScenes(frames, 'auto').map((s) => [...s.boxes.values()]);
    expect(second).toEqual(first);
  });

  it('keeps freed blocks in place so dangling pointers still have a target', () => {
    const live = node([['data', '7', false], ['next', 'NULL', true]]);
    const f1 = frameOf([live]);
    const f2 = frameOf([{ ...live, freed: true, fields: [] }]);
    const [s1, s2] = buildScenes([f1, f2], 'auto');
    expect(s2.boxes.get(live.id)!.x).toBe(s1.boxes.get(live.id)!.x);
  });
});

describe('stage routing', () => {
  it('sends pure linked-list traces to the list stage and everything else to the universal stage', async () => {
    const { isPureListTrace } = await import('@/src/renderer/scene');
    const check = (raw: unknown) => {
      const frames = load(raw);
      return isPureListTrace(frames, buildScenes(frames, 'auto'));
    };
    expect(check(reverse)).toBe(true);
    expect(check(graph)).toBe(false);
    expect(check(bst)).toBe(false);
    expect(check(arraySearch)).toBe(false);
  });
});
