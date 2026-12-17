import { describe, expect, it } from 'vitest';
import type { HeapNode, Step } from '@/lib/types';
import { buildListFrames, captionFor, diffFrames } from '@/src/utils/listModel';

const node = (addr: string, data: string, next: string): HeapNode => ({ addr, data, next });
const list = [node('0x8040', '10', '0x8020'), node('0x8020', '20', '0x8000'), node('0x8000', '30', 'NULL')];
const step = (line: number, title: string, head: string, heap: HeapNode[], n?: string): Step => ({
  line, title, detail: '', out: [], heap,
  frames: [
    { fn: 'main', vars: [{ name: 'head', type: 'Node *', value: head, addr: '0x7ff0' }] },
    ...(n !== undefined ? [{ fn: 'push_front', vars: [{ name: 'n', type: 'Node *', value: n, addr: '0x7fe0' }] }] : []),
  ],
});

// push_front(head, 5) on 10 -> 20 -> 30, then the caller stores the result in head.
const trace: Step[] = [
  step(9, 'push_front() starts with your inputs', '0x8040', list),
  step(10, 'malloc', '0x8040', [...list, node('0x8060', '?', '?')], '0x8060'),
  step(11, 'n->data = value;', '0x8040', [...list, node('0x8060', '5', '?')], '0x8060'),
  step(12, 'n->next = head;', '0x8040', [...list, node('0x8060', '5', '0x8040')], '0x8060'),
  step(14, 'head = push_front(head, value)', '0x8060', [...list, node('0x8060', '5', '0x8040')]),
];

const captions = (steps: Step[]) => {
  const frames = buildListFrames(steps);
  return frames.map((after, i) => captionFor(frames[i - 1], after, diffFrames(frames[i - 1], after), steps[i].title));
};

describe('push front on the list stage', () => {
  it('drops the new node in front of the row, so it never crosses the list to join it', () => {
    const frames = buildListFrames(trace);
    expect(frames[1].order).toEqual(['0x8060', '0x8040', '0x8020', '0x8000']);
    expect(frames[1].nodes.get('0x8060')).toMatchObject({ slot: 0, row: 1 });
    // Once head takes it, it is in the row, in the same slot: no jump.
    expect(frames[4].order).toEqual(['0x8060', '0x8040', '0x8020', '0x8000']);
    expect(frames[4].nodes.get('0x8060')).toMatchObject({ slot: 0, row: 0 });
  });

  it('says what happened, without calling the link a reversal', () => {
    expect(captions(trace)).toEqual([
      'push_front() starts with your inputs',
      'malloc creates a new node at 0x8060, not linked to anything yet',
      'n->data = value;',
      'n->next = head: [5] now points to the front node [10]',
      'head now points to [5], the new front of the list',
    ]);
  });

  it('keeps a node appended at the tail at the end of the row', () => {
    const append: Step[] = [
      step(1, 'start', '0x8040', list),
      step(2, 'malloc', '0x8040', [...list, node('0x8060', '40', '?')], '0x8060'),
      step(3, 'link', '0x8040', [list[0], list[1], node('0x8000', '30', '0x8060'), node('0x8060', '40', 'NULL')], '0x8060'),
    ];
    expect(buildListFrames(append)[1].order).toEqual(['0x8040', '0x8020', '0x8000', '0x8060']);
  });
});
