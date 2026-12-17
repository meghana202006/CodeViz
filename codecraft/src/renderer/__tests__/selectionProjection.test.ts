import { describe, expect, it } from 'vitest';
import type { FrameNode, TraceFrame } from '@/lib/trace';
import { buildScenes } from '@/src/renderer/scene';
import { extractCIdentifiers, stripCComments } from '@/src/utils/stepFacts';
import { projectTraceToSelection } from '@/src/utils/stepFrames';

function makeNode(id: string, data: string, next: string): FrameNode {
  return {
    id,
    type: 'struct Node',
    region: 'heap',
    freed: false,
    fields: [
      { name: 'data', value: data, pointer: false, address: id },
      { name: 'next', value: next, pointer: true, address: `${id}+8` },
    ],
  };
}

function makeFrame(
  step: number,
  line: number,
  nodes: FrameNode[],
  stackVars: TraceFrame['stack_vars'],
  callStack = ['main'],
): TraceFrame {
  const ids = new Set(nodes.map((n) => n.id));
  const edges = nodes.flatMap((n) =>
    n.fields
      .filter((f) => f.pointer)
      .map((f) => ({
        from: n.id,
        field: f.name,
        to: f.value !== 'NULL' && ids.has(f.value) ? f.value : null,
      })),
  );
  return {
    step,
    line_number: line,
    event: 'assign',
    call_stack: callStack,
    stack_vars: stackVars,
    nodes,
    edges,
    cursors: [],
    stdout_delta: '',
  };
}

describe('stripCComments & extractCIdentifiers', () => {
  it('treats comments and whitespace as empty code', () => {
    expect(stripCComments('  // just a comment\n  /* block\n  comment */  ').trim()).toBe('');
    expect(stripCComments('  int x = 1; // keep code').trim()).toBe('int x = 1;');
  });

  it('extracts C identifiers while ignoring keywords and comments', () => {
    const ids = extractCIdentifiers('/* curr */ if (curr != NULL) { curr = curr->next; }');
    expect(ids).toEqual(new Set(['curr', 'next']));
  });
});

describe('projectTraceToSelection', () => {
  const n1 = makeNode('0x1000', '10', '0x2000');
  const n2 = makeNode('0x2000', '20', '0x3000');
  const n3 = makeNode('0x3000', '30', 'NULL');
  const nodes = [n1, n2, n3];

  it('filters frames, groups loop passes, and records entry/exit snapshots', () => {
    const vars = (currVal: string, iVal: string): TraceFrame['stack_vars'] => [
      { frame: 'main', frame_depth: 0, name: 'head', type: 'Node*', address: '0x10', value: '0x1000' },
      { frame: 'main', frame_depth: 0, name: 'curr', type: 'Node*', address: '0x18', value: currVal },
      { frame: 'main', frame_depth: 0, name: 'i', type: 'int', address: '0x20', value: iVal },
    ];

    const trace: TraceFrame[] = [
      makeFrame(0, 5, nodes, vars('0x1000', '0')),
      makeFrame(1, 10, nodes, vars('0x1000', '0')), // while check
      makeFrame(2, 11, nodes, vars('0x1000', '0')), // pass 1
      makeFrame(3, 12, nodes, vars('0x2000', '1')), // pass 1
      makeFrame(4, 10, nodes, vars('0x2000', '1')), // while check
      makeFrame(5, 11, nodes, vars('0x2000', '1')), // pass 2
      makeFrame(6, 12, nodes, vars('0x3000', '2')), // pass 2
      makeFrame(7, 15, nodes, vars('0x3000', '2')),
    ];

    // Also test reversed selection bounds (endLine < startLine)
    const projected = projectTraceToSelection(trace, {
      startLine: 12,
      endLine: 11,
      selectedText: 'curr = curr->next;\ni++;',
    });

    expect(projected).toHaveLength(4);
    expect(projected.map((f) => [f.passIndex, f.totalPasses, f.stepInPass, f.passStepCount])).toEqual([
      [1, 2, 1, 2],
      [1, 2, 2, 2],
      [2, 2, 1, 2],
      [2, 2, 2, 2],
    ]);

    expect(projected[0].entryFrame?.line_number).toBe(10);
    expect(projected[0].exitFrame.line_number).toBe(12);
    expect(projected[2].entryFrame?.line_number).toBe(10);
    expect(projected[0].mutated.length).toBeGreaterThan(0);
  });

  it('keeps 1-hop pointer targets visible and dims unrelated vars/nodes without removing them', () => {
    const vars: TraceFrame['stack_vars'] = [
      { frame: 'main', frame_depth: 0, name: 'head', type: 'Node*', address: '0x10', value: '0x1000' },
      { frame: 'main', frame_depth: 0, name: 'curr', type: 'Node*', address: '0x18', value: '0x1000' },
      { frame: 'main', frame_depth: 0, name: 'unrelated', type: 'int', address: '0x28', value: '99' },
    ];
    const trace = [makeFrame(0, 14, nodes, vars)];

    const projected = projectTraceToSelection(trace, {
      startLine: 14,
      endLine: 14,
      selectedText: 'Node* nextNode = curr->next;',
    });

    expect(projected).toHaveLength(1);
    const frame = projected[0];
    expect(frame.entryFrame).toBeNull();

    // `curr` is kept; `head` and `unrelated` are dimmed.
    expect(frame.stack_vars.find((v) => v.name === 'curr')?.dimmed).toBeUndefined();
    expect(frame.stack_vars.find((v) => v.name === 'head')?.dimmed).toBe(true);
    expect(frame.stack_vars.find((v) => v.name === 'unrelated')?.dimmed).toBe(true);

    // 0x1000 (curr) and 0x2000 (curr->next, 1-hop) are visible; 0x3000 (2-hop) is dimmed, NOT deleted.
    expect(frame.nodes).toHaveLength(3);
    expect(frame.nodes.find((n) => n.id === '0x1000')?.dimmed).toBeUndefined();
    expect(frame.nodes.find((n) => n.id === '0x2000')?.dimmed).toBeUndefined();
    expect(frame.nodes.find((n) => n.id === '0x3000')?.dimmed).toBe(true);

    // Scene layout preserves all 3 boxes at identical coordinates.
    const fullScene = buildScenes(trace, 'auto')[0];
    const projScene = buildScenes(projected, 'auto')[0];
    expect(projScene.boxes.size).toBe(fullScene.boxes.size);
    for (const id of ['0x1000', '0x2000', '0x3000']) {
      expect(projScene.boxes.get(id)?.x).toBe(fullScene.boxes.get(id)?.x);
      expect(projScene.boxes.get(id)?.y).toBe(fullScene.boxes.get(id)?.y);
    }
    expect(projScene.boxes.get('0x3000')?.dimmed).toBe(true);
    expect(projScene.boxes.get('0x2000')?.dimmed).toBeUndefined();
  });

  it('splits contiguous loop back-edges into separate passes', () => {
    const trace = [
      makeFrame(0, 10, nodes, []),
      makeFrame(1, 11, nodes, []),
      makeFrame(2, 10, nodes, []),
      makeFrame(3, 11, nodes, []),
    ];
    const projected = projectTraceToSelection(trace, {
      startLine: 10,
      endLine: 11,
      selectedText: 'while (curr != NULL) {\n curr = curr->next;\n}',
    });
    expect(projected.map((f) => f.passIndex)).toEqual([1, 1, 2, 2]);
    expect(projected[0].totalPasses).toBe(2);
  });

  it('returns an empty array when selected lines were never executed', () => {
    const trace = [makeFrame(0, 5, nodes, []), makeFrame(1, 6, nodes, [])];
    const projected = projectTraceToSelection(trace, {
      startLine: 20,
      endLine: 25,
      selectedText: 'curr = NULL;',
    });
    expect(projected).toEqual([]);
  });
});


describe('selection dimming scope', () => {
  it('ignores a caller variable that shares a name with the running function', () => {
    const outer: FrameNode = { id: '0x7ffcff00', type: 'char[4]', region: 'stack', freed: false, label: 'data', fields: [
      { name: '[0]', value: "'a'", pointer: false, address: '0x7ffcff00' },
    ] };
    const node = makeNode('0x8000', '5', 'NULL');
    const frame = makeFrame(0, 18, [outer, node], [
      { frame: 'main', frame_depth: 0, name: 'data', type: 'char[4]', address: '0x7ffcff00', value: "{'a'}" },
      { frame: 'createNode', frame_depth: 1, name: 'data', type: 'char', address: '0x7ffcfd00', value: "'a'" },
      { frame: 'createNode', frame_depth: 1, name: 'temp', type: 'Node *', address: '0x7ffcfd08', value: '0x8000' },
    ], ['main', 'createNode']);
    const [projected] = projectTraceToSelection([frame], { startLine: 16, endLine: 21, selectedText: 'temp->data = data;' });
    expect(projected.nodes.find((n) => n.id === '0x7ffcff00')?.dimmed).toBe(true);
    expect(projected.nodes.find((n) => n.id === '0x8000')?.dimmed).toBeUndefined();
    expect(projected.stack_vars.filter((v) => !v.dimmed).map((v) => `${v.frame}.${v.name}`)).toEqual(['createNode.data', 'createNode.temp']);
  });
});
