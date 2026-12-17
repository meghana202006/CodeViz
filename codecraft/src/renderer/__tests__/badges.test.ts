import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFrames, type FrameNode, type StackVar, type TraceFrame } from '@/lib/trace';
import { parseSampleFile } from '@/lib/presets';
import type { SamplePresetId } from '@/lib/types';
import { BADGE_H, layoutBadges, lastHeld } from '@/src/renderer/badges';
import { buildScenes } from '@/src/renderer/scene';
import { stepToFrame } from '@/src/utils/stepFrames';
import avl from './fixtures/avl_insert.frames.json';
import arraySearch from './fixtures/array_search.frames.json';
import bst from './fixtures/bst_insert.frames.json';
import graph from './fixtures/graph_adjacency.frames.json';
import queue from './fixtures/queue_circular.frames.json';
import reverse from './fixtures/list_reverse.frames.json';

const treeNode = (id: string, key: string, left = 'NULL', right = 'NULL'): FrameNode => ({
  id, type: 'struct Node', region: 'heap', freed: false,
  fields: [
    { name: 'key', value: key, pointer: false, address: id },
    { name: 'left', value: left, pointer: true, address: `${id}+8` },
    { name: 'right', value: right, pointer: true, address: `${id}+16` },
  ],
});
const ptr = (name: string, value: string, frame: string, depth: number): StackVar => ({
  frame, frame_depth: depth, name, type: 'struct Node *', address: `0x7ffd${depth}${name.length}`, value,
});
const frameOf = (nodes: FrameNode[], vars: StackVar[]): TraceFrame => ({
  step: 0, line_number: 1, event: 'assign', call_stack: ['main'], stack_vars: vars, nodes,
  edges: nodes.flatMap((n) => n.fields.filter((f) => f.pointer).map((f) => ({ from: n.id, field: f.name, to: f.value === 'NULL' ? null : f.value }))),
  cursors: [], stdout_delta: '',
});

describe('pointer labels', () => {
  const root = treeNode('0x8000', '50', '0x8040');
  const child = treeNode('0x8040', '30');

  it('collapses one name held by several recursive calls into one label, marked active', () => {
    const vars = [ptr('root', '0x8000', 'main', 0), ptr('root', '0x8040', 'insert', 1), ptr('root', '0x8040', 'insert', 2)];
    const frames = [frameOf([root, child], vars)];
    const { spots } = layoutBadges(frames, 0, buildScenes(frames, 'auto')[0]);
    const atChild = spots.filter((spot) => spot.node === child.id);
    expect(atChild).toHaveLength(1);
    expect(atChild[0].text).toBe('root ×2');
    expect(atChild[0].count).toBe(2);
    expect(atChild[0].active).toBe(true);
    // The same name at a different node keeps its own label, told apart by its frame.
    expect(spots.find((spot) => spot.node === root.id)?.text).toBe('root · main');
  });

  it('keeps labels off the parent node: a child with many labels uses rows below it', () => {
    // Six long names: one per row, so the rows above climb into the parent and must be skipped.
    const vars = ['cursor1', 'cursor2', 'cursor3', 'cursor4', 'cursor5', 'cursor6'].map((name) => ptr(name, child.id, 'main', 0));
    const frames = [frameOf([root, child], vars)];
    const scene = buildScenes(frames, 'auto')[0];
    const { spots } = layoutBadges(frames, 0, scene);
    const parent = scene.boxes.get(root.id)!;
    for (const spot of spots) {
      const clear = spot.x + spot.w <= parent.x || parent.x + parent.w <= spot.x || spot.y + BADGE_H <= parent.y || parent.y + parent.h <= spot.y;
      expect(clear, `${spot.text} sits on the parent`).toBe(true);
    }
    expect(spots.some((spot) => spot.y > scene.boxes.get(child.id)!.y)).toBe(true);
  });

  it('puts a NULL pointer beside the node it last held, and one that never held a node in the strip', () => {
    const walking = [ptr('curr', child.id, 'main', 0), ptr('prev', 'NULL', 'main', 0)];
    const fell = [ptr('curr', 'NULL', 'main', 0), ptr('prev', 'NULL', 'main', 0)];
    const frames = [frameOf([root, child], walking), frameOf([root, child], fell)];
    expect(lastHeld(frames, 1).get('0:curr:' + walking[0].address)).toBe(child.id);
    const { spots, strip } = layoutBadges(frames, 1, buildScenes(frames, 'auto')[1]);
    expect(spots).toEqual([expect.objectContaining({ name: 'curr', node: child.id, isNull: true, text: 'curr ⏚' })]);
    expect(strip.map((item) => item.name)).toEqual(['prev']);
  });

  it('does not lend a NULL pointer the history of an earlier call at the same depth and address', () => {
    // insert(root=child) returns; the next insert(NULL, v) reuses depth 1 and the same stack slot.
    const main = ptr('root', root.id, 'main', 0);
    const frames = [
      frameOf([root, child], [main, ptr('root', child.id, 'insert', 1)]),
      frameOf([root, child], [main]),
      frameOf([root, child], [main, ptr('root', 'NULL', 'insert', 1)]),
    ];
    expect(lastHeld(frames, 2).size).toBe(0);
    const { spots, strip } = layoutBadges(frames, 2, buildScenes(frames, 'auto')[2]);
    expect(spots.some((spot) => spot.isNull)).toBe(false);
    expect(strip.map((item) => item.name)).toEqual(['root']);
  });
});

describe('label lanes in every real trace and sample', () => {
  const samples = readdirSync('public/samples').map((file) => {
    const preset = parseSampleFile(file.replace(/\.json$/, '') as SamplePresetId, JSON.parse(readFileSync(`public/samples/${file}`, 'utf8')));
    return [file, preset.steps.map((step, i) => step.frame ?? stepToFrame(step, i))] as const;
  });
  const fixtures = Object.entries({ avl, arraySearch, bst, graph, queue, reverse }).map(([name, raw]) => [name, parseFrames(raw)!] as const);

  it('never overlaps a node box or another label', () => {
    let checked = 0;
    for (const [name, frames] of [...fixtures, ...samples]) {
      const scenes = buildScenes(frames, 'auto');
      scenes.forEach((scene, k) => {
        const { spots } = layoutBadges(frames, k, scene);
        const rects = spots.map((spot) => ({ x: spot.x, y: spot.y, w: spot.w, h: BADGE_H, text: spot.text }));
        for (const r of rects) {
          checked += 1;
          for (const box of scene.boxes.values()) {
            const hit = r.x < box.x + box.w && box.x < r.x + r.w && r.y < box.y + box.h && box.y < r.y + r.h;
            expect(hit, `${name} step ${k}: "${r.text}" overlaps ${box.id}`).toBe(false);
          }
        }
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            const [a, b] = [rects[i], rects[j]];
            const hit = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
            expect(hit, `${name} step ${k}: "${a.text}" overlaps "${b.text}"`).toBe(false);
          }
        }
      });
    }
    expect(checked).toBeGreaterThan(100);
  });
});
