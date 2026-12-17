import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSampleFile } from '@/lib/presets';
import type { SamplePresetId } from '@/lib/types';
import { stepToFrame } from '@/src/utils/stepFrames';
import { parseFrames, type FrameNode, type TraceFrame } from '@/lib/trace';
import { TREE_SEP, TREE_W, isFolded, routeTo, socketOf } from '@/src/renderer/geometry';
import { assignLanes, buildScenes, type Box, type Scene } from '@/src/renderer/scene';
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

describe('arrow lanes', () => {
  /** Boxes in one row, 220 px apart, for edges built by hand. */
  const row = (nodes: FrameNode[]): Map<string, Box> => new Map(nodes.map((n, i) => [n.id, {
    id: n.id, x: i * 220, y: 0, w: 172, h: 80, style: 'struct', cellW: 60, kind: 'list', structure: 0,
  } satisfies Box]));

  it('nests overlapping back-arcs: the shortest takes the inner lane', () => {
    const a = node([['data', '1', false], ['next', 'NULL', true]]);
    const b = node([['data', '2', false], ['next', 'NULL', true]]);
    const c = node([['data', '3', false], ['next', 'NULL', true]]);
    const d = node([['data', '4', false], ['next', 'NULL', true]]);
    // Every node points back at `a`: three under-the-row arcs of growing span.
    b.fields[1].value = a.id; c.fields[1].value = a.id; d.fields[1].value = a.id;
    const frame = frameOf([a, b, c, d]);
    const lanes = assignLanes(frame, row([a, b, c, d]));
    const lane = (n: FrameNode) => lanes.get(`${n.id}|next`) ?? 0;
    expect([lane(b), lane(c), lane(d)]).toEqual([0, 1, 2]);
  });

  it('lets back-arcs that do not overlap share lane 0', () => {
    const a = node([['data', '1', false], ['next', 'NULL', true]]);
    const b = node([['data', '2', false], ['next', 'NULL', true]]);
    const c = node([['data', '3', false], ['next', 'NULL', true]]);
    const d = node([['data', '4', false], ['next', 'NULL', true]]);
    b.fields[1].value = a.id; d.fields[1].value = c.id;
    expect(assignLanes(frameOf([a, b, c, d]), row([a, b, c, d])).size).toBe(0);
  });

  it('draws a doubly linked list with no under-the-row arcs (prev runs straight back)', () => {
    const ns = [1, 2, 3, 4].map((v) => node([['data', String(v), false], ['prev', 'NULL', true], ['next', 'NULL', true]]));
    ns.forEach((n, i) => {
      if (i > 0) n.fields[1].value = ns[i - 1].id;
      if (i < ns.length - 1) n.fields[2].value = ns[i + 1].id;
    });
    const scene = buildScenes([frameOf(ns)], 'auto')[0];
    expect(kinds(scene)).toEqual(['dlist']);
    expect(scene.lanes?.size ?? 0).toBe(0);
  });

  it('never gives two overlapping arcs on the same band the same lane, in any real trace or sample', () => {
    const samples = readdirSync('public/samples').map((file) => {
      const preset = parseSampleFile(file.replace(/\.json$/, '') as SamplePresetId, JSON.parse(readFileSync(`public/samples/${file}`, 'utf8')));
      return preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i));
    });
    for (const frames of [...[avl, arraySearch, bst, graph, queue, reverse].map(load), ...samples]) {
      buildScenes(frames, 'auto').forEach((scene, k) => {
        const frame = frames[k];
        const arcs = frame.edges.flatMap((edge) => {
          const from = scene.boxes.get(edge.from);
          const to = edge.to ? scene.boxes.get(edge.to) : undefined;
          const owner = frame.nodes.find((n) => n.id === edge.from);
          // Arrows from folded cells are not drawn (Phase E1); the rest leave from their folded socket.
          if (!from || !to || !owner || owner.freed || edge.from === edge.to || isFolded(owner, edge.field, from.fold)) return [];
          const lane = scene.lanes?.get(`${edge.from}|${edge.field}`) ?? 0;
          const socket = socketOf(owner, from.style, edge.field, from.cellW, from.fold);
          const s = { x: from.x + socket.at.x, y: from.y + socket.at.y };
          const route = routeTo(s, socket.dir, to, lane);
          return route.under ? [{ lo: Math.min(s.x, route.end.x), hi: Math.max(s.x, route.end.x), base: Math.max(s.y, route.end.y), lane }] : [];
        });
        for (let i = 0; i < arcs.length; i += 1) {
          for (let j = i + 1; j < arcs.length; j += 1) {
            const [a, b] = [arcs[i], arcs[j]];
            const clash = a.lane === b.lane && Math.abs(a.base - b.base) < 40 && a.lo < b.hi && b.lo < a.hi;
            expect(clash, `step ${k}: two arcs share lane ${a.lane}`).toBe(false);
          }
        }
      });
    }
  });
});

describe('tree slots and spacing', () => {
  /** A BST node: key, left, right (pointer values filled in afterwards). */
  const bstNode = (key: string) => node([['key', key, false], ['left', 'NULL', true], ['right', 'NULL', true]]);
  const link = (parent: FrameNode, side: 'left' | 'right', child: FrameNode) => {
    parent.fields[side === 'left' ? 1 : 2].value = child.id;
  };
  const cx = (box: Box) => box.x + box.w / 2;

  it('leans a lone child to its own side by exactly one slot', () => {
    const [n50, n30, n20, n70] = ['50', '30', '20', '70'].map(bstNode);
    link(n50, 'left', n30); link(n50, 'right', n70); link(n30, 'left', n20);
    const scene = buildScenes([frameOf([n50, n30, n20, n70])], 'auto')[0];
    expect(cx(scene.boxes.get(n20.id)!)).toBe(cx(scene.boxes.get(n30.id)!) - (TREE_W + TREE_SEP) / 2);
  });

  it('moves no other node when the empty sibling slot is filled', () => {
    const [n50, n30, n20, n70, n40] = ['50', '30', '20', '70', '40'].map(bstNode);
    link(n50, 'left', n30); link(n50, 'right', n70); link(n30, 'left', n20);
    const before = frameOf([n50, n30, n20, n70].map((n) => ({ ...n, fields: n.fields.map((f) => ({ ...f })) })));
    link(n30, 'right', n40);
    const after = frameOf([n50, n30, n20, n70, n40]);
    const [s1, s2] = buildScenes([before, after], 'auto');
    for (const n of [n50, n30, n20, n70]) {
      expect(s2.boxes.get(n.id)!.x, `${keyOf(after, n.id)} moved`).toBe(s1.boxes.get(n.id)!.x);
      expect(s2.boxes.get(n.id)!.y).toBe(s1.boxes.get(n.id)!.y);
    }
    expect(cx(s2.boxes.get(n40.id)!)).toBe(cx(s2.boxes.get(n30.id)!) + (TREE_W + TREE_SEP) / 2);
  });

  it('keeps at least TREE_SEP between neighbours on one level, in every tree trace and sample', () => {
    const samples = (['bst-inorder', 'avl'] as SamplePresetId[]).map((id) => {
      const preset = parseSampleFile(id, JSON.parse(readFileSync(`public/samples/${id}.json`, 'utf8')));
      return preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i));
    });
    for (const frames of [load(bst), load(avl), ...samples]) {
      buildScenes(frames, 'auto').forEach((scene, k) => {
        scene.structures.filter((s) => s.kind === 'tree').forEach((s) => {
          const level = new Map<number, Box[]>();
          s.ids.forEach((id) => { const b = scene.boxes.get(id)!; level.set(b.y, [...(level.get(b.y) ?? []), b]); });
          level.forEach((row) => {
            row.sort((a, b) => a.x - b.x);
            for (let i = 1; i < row.length; i += 1) {
              expect(row[i].x - (row[i - 1].x + row[i - 1].w), `step ${k}`).toBeGreaterThanOrEqual(TREE_SEP);
            }
          });
        });
      });
    }
  });
});

describe('list rows keep their slots while being rewired', () => {
  const listNode = (v: string) => node([['data', v, false], ['next', 'NULL', true]]);
  const clone = (ns: FrameNode[]) => ns.map((n) => ({ ...n, fields: n.fields.map((f) => ({ ...f })) }));
  const xOf = (scene: Scene, n: FrameNode) => scene.boxes.get(n.id)!.x;

  /** True when one next-chain runs through every live heap node (the row may settle then). */
  const whole = (frame: TraceFrame) => {
    const live = frame.nodes.filter((n) => n.region === 'heap' && !n.freed);
    const next = new Map(frame.edges.filter((e) => e.to).map((e) => [e.from, e.to!]));
    const targets = new Set(next.values());
    const head = live.find((n) => !targets.has(n.id));
    const seen = new Set<string>();
    for (let id = head?.id; id && !seen.has(id); id = next.get(id)) seen.add(id);
    return live.length > 0 && seen.size === live.length;
  };

  it('moves list nodes only on steps where one chain reaches the whole row (reversal fixture)', () => {
    const frames = load(reverse);
    const scenes = buildScenes(frames, 'auto');
    let settles = 0;
    for (let k = 1; k < scenes.length; k += 1) {
      const moved = frames[k].nodes.filter((n) => !n.freed && scenes[k - 1].boxes.has(n.id) && scenes[k].boxes.get(n.id)!.x !== scenes[k - 1].boxes.get(n.id)!.x);
      if (moved.length) {
        expect(whole(frames[k]), `step ${k} moved ${moved.map((n) => keyOf(frames[k], n.id)).join(',')} mid-rewire`).toBe(true);
        settles += 1;
      }
    }
    expect(settles).toBeGreaterThan(0);
  });

  it('keeps a node that was unlinked but not freed in its slot, in one row', () => {
    const [a, b, c] = ['1', '2', '3'].map(listNode);
    a.fields[1].value = b.id; b.fields[1].value = c.id;
    const linked = frameOf(clone([a, b, c]));
    a.fields[1].value = c.id; // a->next = b->next (b still points at c)
    const bypassed = frameOf(clone([a, b, c]));
    const [s1, s2] = buildScenes([linked, bypassed], 'auto');
    expect(kinds(s2)).toEqual(['list']);
    for (const n of [a, b, c]) expect(xOf(s2, n)).toBe(xOf(s1, n));
  });

  it('keeps a mid-insert Y shape (two pointers into one node) as a list row, then settles', () => {
    const [a, c, n] = ['1', '3', '2'].map(listNode);
    a.fields[1].value = c.id;
    const f1 = frameOf(clone([a, c]));
    const f2 = frameOf(clone([a, c, n])); // n = malloc(...)
    n.fields[1].value = c.id; // n->next = a->next
    const f3 = frameOf(clone([a, c, n]));
    a.fields[1].value = n.id; // a->next = n
    const f4 = frameOf(clone([a, c, n]));
    const [s1, , s3, s4] = buildScenes([f1, f2, f3, f4], 'auto');
    expect(kinds(s3)).toEqual(['list']);
    expect(xOf(s3, a)).toBe(xOf(s1, a));
    expect(xOf(s3, c)).toBe(xOf(s1, c));
    const order = [a, n, c].sort((p, q) => xOf(s4, p) - xOf(s4, q)).map((x) => keyOf(f4, x.id));
    expect(order).toEqual(['1', '2', '3']);
  });

  it('gives overlapping skip arcs over the row different lanes', () => {
    const [a, b, c, d] = ['1', '2', '3', '4'].map(listNode);
    a.fields[1].value = c.id; // skips b
    b.fields[1].value = d.id; // skips c
    const boxes = new Map([a, b, c, d].map((n, i) => [n.id, {
      id: n.id, x: i * (172 + 64), y: 0, w: 172, h: 80, style: 'struct', cellW: 60, kind: 'list', structure: 0,
    } satisfies Box]));
    const lanes = assignLanes(frameOf([a, b, c, d]), boxes);
    expect(lanes.get(`${a.id}|next`) ?? 0).not.toBe(lanes.get(`${b.id}|next`) ?? 0);
  });
});

describe('arc height for the camera fit', () => {
  it('reports how far a skip arc rises above the row, and 0 for a straight row', () => {
    const [a, b, c] = ['1', '2', '3'].map((v) => node([['data', v, false], ['next', 'NULL', true]]));
    a.fields[1].value = b.id; b.fields[1].value = c.id;
    const linked = frameOf([a, b, c].map((n) => ({ ...n, fields: n.fields.map((f) => ({ ...f })) })));
    a.fields[1].value = c.id; // skip b: the arrow arcs over it
    const [s1, s2] = buildScenes([linked, frameOf([a, b, c])], 'auto');
    expect(s1.top).toBe(0);
    expect(s2.top).toBeLessThan(-40);
    const rowTop = Math.min(...[...s2.boxes.values()].map((box) => box.y));
    expect(s2.top!).toBeLessThan(rowTop);
  });
});
