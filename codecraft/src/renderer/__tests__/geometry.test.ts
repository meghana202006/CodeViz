import { describe, expect, it } from 'vitest';
import type { FrameNode } from '@/lib/trace';
import {
  GAP_X, LANE_GAP, NULL_STUB, SKIP_X, STRUCT_HEADER, STRUCT_MAX_ROWS, STRUCT_ROW, STRUCT_W, edgeRole, nullStub, routeTo, sizeOf, socketOf, structRows,
} from '@/src/renderer/geometry';

const struct = (fields: [string, string, boolean][]): FrameNode => ({
  id: '0x8000',
  type: 'struct Node',
  region: 'heap',
  freed: false,
  fields: fields.map(([name, value, pointer], i) => ({ name, value, pointer, address: `0x${(0x8000 + i * 8).toString(16)}` })),
});

describe('lanes for arrows that loop under a row', () => {
  // A `next` socket on the right pointing at a node further left: the arc goes under the row.
  const s = { x: 400, y: 50 };
  const target = { x: 0, y: 20, w: STRUCT_W, h: 80 };

  it('keeps lane 0 identical to the original route', () => {
    const route = routeTo(s, 'right', target);
    expect(route.under).toBe(true);
    expect(route.c1.y).toBe(Math.max(s.y, target.y + target.h) + 78);
  });

  it('dips one LANE_GAP deeper per lane', () => {
    const lane0 = routeTo(s, 'right', target, 0);
    const lane2 = routeTo(s, 'right', target, 2);
    expect(lane2.c1.y - lane0.c1.y).toBe(2 * LANE_GAP);
    expect(lane2.c2.y - lane0.c2.y).toBe(2 * LANE_GAP);
    expect(lane2.end).toEqual(lane0.end);
  });

  it('ignores the lane for straight arrows to the next node', () => {
    // The adjacent node: one GAP_X past the socket's card edge (Phase C: farther targets arc over).
    const next = { x: s.x + 10 + GAP_X, y: 20, w: STRUCT_W, h: 80 };
    const route = routeTo(s, 'right', next, 3);
    expect(route.under || route.over).toBeFalsy();
    expect(route).toEqual(routeTo(s, 'right', next, 0));
  });
});

describe('arrows that skip nodes in their own row', () => {
  const s = { x: 162, y: 50 }; // `next` socket of a card at x 0
  const skip = { x: 2 * (STRUCT_W + GAP_X), y: 20, w: STRUCT_W, h: 80 }; // two slots along

  it('arcs over the row and enters the target through the side of its header, not its top edge', () => {
    const route = routeTo(s, 'right', skip);
    expect(route.over).toBe(true);
    expect(route.c1.y).toBeLessThan(skip.y);
    expect(route.c2.y).toBeLessThan(skip.y);
    // Pointer badges sit on top edges: the arrow ends on the near (left) edge, just below the top.
    expect(route.end.x).toBe(skip.x);
    expect(route.end.y).toBeGreaterThan(skip.y);
    expect(route.end.y).toBeLessThan(skip.y + STRUCT_HEADER);
    // It rises and descends in the gaps between cards.
    expect(route.c1.x).toBeLessThan(STRUCT_W + GAP_X);
    expect(route.c2.x).toBeGreaterThan(skip.x - GAP_X);
  });

  it('rises one LANE_GAP higher per lane', () => {
    expect(routeTo(s, 'right', skip, 0).c1.y - routeTo(s, 'right', skip, 2).c1.y).toBe(2 * LANE_GAP);
  });

  it('mirrors for a back-pointer skipping nodes to its left', () => {
    const from = { x: 2 * (STRUCT_W + GAP_X) + 10, y: 50 }; // `prev` socket two slots along
    const first = { x: 0, y: 20, w: STRUCT_W, h: 80 };
    const route = routeTo(from, 'left', first);
    expect(route.over).toBe(true);
    expect(route.end.x).toBe(first.x + first.w);
    expect(route.end.y).toBeGreaterThan(first.y);
    expect(route.c2.x).toBeLessThan(first.x + first.w + GAP_X);
  });

  it('keeps straight arrows to targets on another row and to the adjacent node', () => {
    expect(routeTo(s, 'right', { ...skip, y: 400 }).over).toBeFalsy();
    expect(routeTo(s, 'right', { ...skip, x: s.x + SKIP_X - 1 }).over).toBeFalsy();
  });
});

describe('back-pointer sockets', () => {
  const node = struct([['data', '7', false], ['prev', '0x7000', true], ['next', '0x9000', true]]);

  it('classifies prev/parent as back edges and next/left/right as links', () => {
    expect(edgeRole('prev')).toBe('back');
    expect(edgeRole('parent')).toBe('back');
    expect(['next', 'left', 'right'].map(edgeRole)).toEqual(['link', 'link', 'link']);
  });

  it('puts the prev socket on the left edge and next on the right', () => {
    const prev = socketOf(node, 'struct', 'prev');
    const next = socketOf(node, 'struct', 'next');
    expect(prev.dir).toBe('left');
    expect(prev.at.x).toBeLessThan(STRUCT_W / 2);
    expect(next.dir).toBe('right');
    expect(next.at.x).toBeGreaterThan(STRUCT_W / 2);
  });

  it('runs a prev arrow straight into the right edge of the node before it', () => {
    const s = { x: STRUCT_W + GAP_X + 10, y: 60 }; // `prev` socket of the adjacent card
    const before = { x: 0, y: 20, w: STRUCT_W, h: 80 };
    const route = routeTo(s, 'left', before);
    expect(route.under).toBe(false);
    expect(route.end.x).toBe(before.x + before.w);
  });

  it('loops a prev arrow under the row when its target is to the right', () => {
    const s = { x: 10, y: 60 };
    const after = { x: 300, y: 20, w: STRUCT_W, h: 80 };
    expect(routeTo(s, 'left', after).under).toBe(true);
  });
});

describe('struct rows past the row limit', () => {
  const data = Array.from({ length: 10 }, (_, i): [string, string, boolean] => [`f${i}`, String(i), false]);
  const node = struct([...data, ['next', '0x9000', true]]);

  it('always shows pointer fields, in field order', () => {
    const { shown, hidden } = structRows(node);
    expect(shown).toHaveLength(STRUCT_MAX_ROWS);
    expect(hidden).toBe(node.fields.length - STRUCT_MAX_ROWS);
    expect(shown.map((field) => field.name)).toContain('next');
    expect(shown[shown.length - 1].name).toBe('next');
  });

  it('starts the arrow from the row the pointer is drawn on', () => {
    const { shown } = structRows(node);
    const row = shown.findIndex((field) => field.name === 'next');
    const socket = socketOf(node, 'struct', 'next');
    expect(socket.at.y).toBe(STRUCT_HEADER + row * STRUCT_ROW + STRUCT_ROW / 2 + 3);
    // and that row lies inside the card
    expect(socket.at.y).toBeLessThan(sizeOf(node, 'struct').h);
  });

  it('keeps the card height unchanged for short structs', () => {
    const small = struct([['data', '1', false], ['next', 'NULL', true]]);
    expect(structRows(small)).toEqual({ shown: small.fields, hidden: 0 });
    expect(sizeOf(small, 'struct').h).toBe(STRUCT_HEADER + 2 * STRUCT_ROW + 6);
  });
});

describe('NULL child stubs', () => {
  const at = { x: 8, y: 50 };

  it('leaves a left socket down and to the left, NULL_STUB long', () => {
    const stub = nullStub(at, 'left');
    expect(stub.to.x).toBeLessThan(at.x);
    expect(stub.to.y).toBeGreaterThan(at.y);
    expect(Math.hypot(stub.to.x - at.x, stub.to.y - at.y)).toBeCloseTo(NULL_STUB, 6);
  });

  it('mirrors for a right socket, with a level ground bar centred on the end', () => {
    const left = nullStub(at, 'left');
    const right = nullStub(at, 'right');
    expect(right.to.x - at.x).toBeCloseTo(at.x - left.to.x, 6);
    expect(right.to.y).toBe(left.to.y);
    expect(right.bar[0].y).toBe(right.bar[1].y);
    expect((right.bar[0].x + right.bar[1].x) / 2).toBeCloseTo(right.to.x, 6);
  });
});
