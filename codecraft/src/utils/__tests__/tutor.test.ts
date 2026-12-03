import { describe, expect, it } from 'vitest';
import type { TraceFrame } from '@/lib/trace';
import { sentences, speakable } from '@/src/utils/speakable';
import { describeChanges, inputReadLine, nodeLabel, summarizeMemory } from '@/src/utils/stepFacts';

const frame = (patch: Partial<TraceFrame>): TraceFrame => ({
  step: 0,
  line_number: 1,
  event: 'assign',
  call_stack: ['main'],
  stack_vars: [],
  nodes: [],
  edges: [],
  cursors: [],
  stdout_delta: '',
  ...patch,
});

const node = (id: string, data: string, next: string, freed = false) => ({
  id,
  type: 'Node',
  region: 'heap' as const,
  freed,
  fields: [
    { name: 'data', value: data, pointer: false, address: id },
    { name: 'next', value: next, pointer: true, address: `${id}+8` },
  ],
});

describe('speakable', () => {
  it('reads C operators as words and drops addresses', () => {
    expect(speakable('head->next == NULL at 0x7ffd0010')).toBe("head's next equals NULL at this address");
    expect(speakable('`a[i]++`')).toBe('a at i plus plus');
  });

  it('splits sentences', () => {
    expect(sentences('One. Two! Three?')).toEqual(['One.', 'Two!', 'Three?']);
    expect(sentences('No stop')).toEqual(['No stop']);
    // Dots inside names and numbers are not sentence ends.
    expect(sentences('s.items holds 3.5 now. Next.')).toEqual(['s.items holds 3.5 now.', 'Next.']);
  });
});

describe('inputReadLine', () => {
  it('says the typed value and the variable that received it', () => {
    expect(inputReadLine(' 21 ', ['n changed from ? to 21'])).toBe('You entered 21, so n now holds 21.');
    expect(inputReadLine('7', ['printed "x"', 'new variable age (int) = 7'])).toBe('You entered 7, so age now holds 7.');
  });

  it('still answers when no variable changed', () => {
    expect(inputReadLine('', [])).toBe('You pressed Enter. The program reads it and carries on.');
    expect(inputReadLine('abc', [])).toBe('You entered abc. The program reads it and carries on.');
  });
});

describe('describeChanges', () => {
  it('reports allocation, pointer moves, frees and output', () => {
    const before = frame({
      stack_vars: [{ frame: 'main', name: 'head', type: 'Node *', address: '0x7ffd0000', value: '0x8000' }],
      nodes: [node('0x8000', '10', 'NULL')],
      edges: [{ from: '0x8000', field: 'next', to: null }],
    });
    const after = frame({
      stack_vars: [{ frame: 'main', name: 'head', type: 'Node *', address: '0x7ffd0000', value: '0x8020' }],
      nodes: [node('0x8000', '10', 'NULL', true), node('0x8020', '20', '0x8000')],
      edges: [{ from: '0x8020', field: 'next', to: '0x8000' }],
      stdout_delta: 'done\n',
    });
    const facts = describeChanges(after, before);
    expect(facts).toContain('head now points to Node(data 20)');
    expect(facts).toContain('malloc created a new Node(data 20)');
    expect(facts).toContain('Node(data 10) was freed');
    expect(facts).toContain('printed "done"');
  });

  it('summarizes memory without raw addresses for pointers', () => {
    const summary = summarizeMemory(
      frame({
        stack_vars: [{ frame: 'main', name: 'head', type: 'Node *', address: '0x7ffd0000', value: '0x8000' }],
        nodes: [node('0x8000', '10', 'NULL')],
      }),
    );
    expect(summary).toContain('main.head (Node *) = -> Node(data 10)');
    expect(summary).toContain('Node(data 10): data=10, next=NULL');
    expect(nodeLabel(undefined)).toBe('unknown memory');
  });
});
