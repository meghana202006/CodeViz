import { describe, expect, it } from 'vitest';
import { buildHarnessCandidates, enclosingFunction, remapHarnessPayload, selectionReached, selectionWindow } from '@/lib/selectionHarness';

const FILE = ['#include <stdlib.h>', 'typedef struct Node { int data; struct Node *next; } Node;', '', 'int sum(Node *head) {', '  int t = 0;', '  return t;', '}'].join('\n');

describe('buildHarnessCandidates', () => {
  it('keeps the whole file on its own lines and appends the driver for a function', () => {
    const [inPlace, minimal] = buildHarnessCandidates({
      fullCode: FILE, definitions: '#include <stdlib.h>', startLine: 4, endLine: 7, hasMain: false,
      harness: { mode: 'helper_driver', preamble: '', driver: 'int main(void) { sum(0); return 0; }' },
    });
    expect(inPlace.label).toBe('in-place');
    expect(inPlace.source.split('\n').slice(0, 7).join('\n')).toBe(FILE);
    expect(inPlace.lineMap.slice(0, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, null]);
    expect(minimal.lineMap).toEqual([null, 4, 5, 6, 7, null]);
  });

  it('wraps loose statements in a main where they stand, globals first, then with the preamble', () => {
    const code = 'int a[3] = {3, 1, 2};\n\nfor (int i = 0; i < 3; i++)\n  a[i] *= 2;\n';
    const candidates = buildHarnessCandidates({
      fullCode: code, definitions: '', startLine: 3, endLine: 4, hasMain: false,
      harness: { mode: 'wrap_in_main', preamble: 'int a[3] = {3, 1, 2};', driver: 'return 0;' },
    });
    expect(candidates.map((c) => c.label)).toEqual(['in-place', 'in-place-preamble', 'minimal']);
    expect(candidates[0].source).toBe('int a[3] = {3, 1, 2};\n\nint main(void) {\nfor (int i = 0; i < 3; i++)\n  a[i] *= 2;\nreturn 0;\n}\n');
    expect(candidates[0].lineMap).toEqual([1, 2, null, 3, 4, null, null]);
  });

  it('renames the file\'s own main out of the way when it has one', () => {
    const candidates = buildHarnessCandidates({
      fullCode: FILE, definitions: '', startLine: 4, endLine: 7, hasMain: true,
      harness: { mode: 'helper_driver', preamble: '', driver: 'sum(0);' },
    });
    expect(candidates.map((c) => c.label)).toEqual(['renamed-main', 'minimal']);
    expect(candidates[0].source.startsWith('#define main __cc_user_main\n#include <stdlib.h>')).toBe(true);
    expect(candidates[0].source).toContain('#undef main\nint main(void) {\nsum(0);');
    expect(candidates[0].lineMap.slice(0, 9)).toEqual([null, 1, 2, 3, 4, 5, 6, 7, null]);
    candidates.shift();
    expect(candidates[0].source).toContain('int main(void) {\nsum(0);');
  });
});

describe('remapHarnessPayload', () => {
  it('maps lines back, drops glue steps and renumbers frames', () => {
    const lineMap = [1, 2, null, 3, 4, null];
    const frame = (step: number, line: number) => ({ step, line_number: line, nodes: [{ id: '0x8000', alloc_line: 3 }] });
    const out = remapHarnessPayload({
      success: true,
      trace: [{ line: 3 }, { line: 4 }, { line: 5 }, { line: 6 }],
      frames: [frame(0, 3), frame(1, 4), frame(2, 5), frame(3, 6)],
      diagnostics: [{ line: 5, message: 'w', severity: 'warning' }, { line: 6, message: 'glue', severity: 'warning' }],
    }, lineMap)!;
    expect((out.trace as { line: number }[]).map((s) => s.line)).toEqual([3, 4]);
    expect((out.frames as { step: number; line_number: number }[]).map((f) => [f.step, f.line_number])).toEqual([[0, 3], [1, 4]]);
    expect((out.frames as { nodes: { alloc_line: number }[] }[])[0].nodes[0].alloc_line).toBe(3);
    expect(out.diagnostics).toEqual([{ line: 4, message: 'w', severity: 'warning' }]);
  });

  it('names the learner\'s line when a scanf waits for input', () => {
    // `#define main __cc_user_main` sits on harness line 1, so user line 7 is harness line 8.
    const lineMap = [null, 1, 2, 3, 4, 5, 6, 7];
    const out = remapHarnessPayload({
      success: true, needsInput: true, inputLine: 8,
      trace: [{ line: 7, title: 's = 0' }, { line: 8, title: 'Waiting for input on line 8', needsInput: true }],
      frames: [{ line_number: 7, annotation: { title: 's = 0' } }, { line_number: 8, annotation: { title: 'Waiting for input on line 8', explanation: 'x' } }],
    }, lineMap)!;
    expect((out.trace as { title: string }[]).map((s) => s.title)).toEqual(['s = 0', 'Waiting for input on line 7']);
    expect((out.frames as { annotation: { title: string; explanation?: string } }[])[1].annotation).toEqual({ title: 'Waiting for input on line 7', explanation: 'x' });
    expect(out.inputLine).toBe(7);
  });

  it('says "your inputs", not sample data, when the learner typed them', () => {
    const lineMap = [null, 2, 3];
    const payload = {
      trace: [{ line: 1, title: 'glue' }, { line: 2, title: 'a' }, { line: 3, title: 'b' }],
      frames: [1, 2, 3].map((line) => ({ line_number: line, call_stack: ['main', 'push_front'] })),
    };
    expect((remapHarnessPayload(payload, lineMap, { typed: true })!.trace as { title: string }[])[0].title).toBe('push_front() starts with your inputs');
    expect((remapHarnessPayload(payload, lineMap)!.trace as { title: string }[])[0].title).toBe('push_front() starts with the sample data');
  });

  it('keeps the first step back in main after the call, and shows driver variables by their parameter names', () => {
    // harness: 1 glue (driver builds), 2-3 the function, 4 glue (main stores the result), 5 glue.
    const lineMap = [null, 10, 13, null, null];
    const main = (head: string) => ({ fn: 'main', vars: [{ name: 'seed_head', type: 'Node *', value: head, addr: '0x7ff0' }] });
    const inFn = { fn: 'push_front', vars: [{ name: 'head', type: 'Node *', value: '0x8000', addr: '0x7fe0' }] };
    const out = remapHarnessPayload({
      trace: [1, 2, 3, 4, 5].map((line, i) => ({
        line, title: `t${line}`, frames: i === 1 || i === 2 ? [main('0x8000'), inFn] : [main(i < 3 ? '0x8000' : '0x8020')],
      })),
      frames: [1, 2, 3, 4, 5].map((line, i) => ({
        line_number: line, call_stack: i === 1 || i === 2 ? ['main', 'push_front'] : ['main'],
        stack_vars: [{ frame: 'main', name: 'seed_head', value: i < 3 ? '0x8000' : '0x8020' }],
      })),
    }, lineMap, {
      typed: true, driverPrefix: 'seed_',
      afterReturn: { line: 14, title: 'head = push_front(head, value)', detail: 'Back in the caller.' },
    })!;
    const trace = out.trace as { line: number; title: string; frames: { vars: { name: string; value: string }[] }[] }[];
    expect(trace.map((s) => s.line)).toEqual([10, 13, 14]);
    expect(trace[2].title).toBe('head = push_front(head, value)');
    expect(trace[2].frames[0].vars[0]).toMatchObject({ name: 'head', value: '0x8020' });
    expect(trace[0].frames[1].vars[0].name).toBe('head');
    const frames = out.frames as { annotation: { title: string }; stack_vars: { name: string }[] }[];
    expect(frames[2].annotation.title).toBe('head = push_front(head, value)');
    expect(frames[0].stack_vars[0].name).toBe('head');
    // Without afterReturn the glue after the call stays hidden.
    expect((remapHarnessPayload({ trace: [{ line: 2 }, { line: 4 }], frames: [{ line_number: 2, call_stack: ['main', 'f'] }, { line_number: 4, call_stack: ['main'] }] }, lineMap)!.trace as unknown[]).length).toBe(1);
  });

  it('returns null when only glue ran', () => {
    expect(remapHarnessPayload({ trace: [{ line: 3 }], frames: [{ line_number: 3 }] }, [1, 2, null])).toBeNull();
  });
});

describe('enclosingFunction', () => {
  const code = [
    '#include <stdlib.h>',            // 1
    'typedef struct N { int v; } N;', // 2
    '/* helper { not code } */',      // 3
    'int count(N *a,',                // 4
    '          int n) {',             // 5
    '  int c = 0;',                   // 6
    '  for (int i = 0; i < n; i++) {',// 7
    "    if (a[i].v == '}') c++;",  // 8
    '  }',                            // 9
    '  return c;',                    // 10
    '}',                              // 11
    'int main(void) {',               // 12
    '  return 0;',                    // 13
    '}',                              // 14
  ].join('\n');

  it('finds the function around a partial selection, signature to closing brace', () => {
    expect(enclosingFunction(code, 7, 9)).toEqual({ startLine: 4, endLine: 11, name: 'count' });
  });

  it('is null for main, for type definitions and for code outside any function', () => {
    expect(enclosingFunction(code, 13, 13)).toBeNull();
    expect(enclosingFunction(code, 2, 2)).toBeNull();
    expect(enclosingFunction(code, 10, 13)).toBeNull();
  });
});

describe('selectionReached', () => {
  it('is true only when a step ran a selected line', () => {
    expect(selectionReached([{ line: 20 }, { line: 22 }], { startLine: 9, endLine: 18 })).toBe(false);
    expect(selectionReached([{ line: 20 }, { line: 12 }], { startLine: 9, endLine: 18 })).toBe(true);
  });
});

describe('selectionWindow', () => {
  it('spans the first to the last step on the selected lines', () => {
    const trace = [5, 7, 3, 8, 7, 9].map((line) => ({ line }));
    expect(selectionWindow(trace, { startLine: 7, endLine: 8 })).toEqual({ start: 1, end: 4 });
    expect(selectionWindow(trace, { startLine: 20, endLine: 22 })).toBeNull();
  });
});
