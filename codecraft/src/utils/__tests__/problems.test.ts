import { describe, expect, it } from 'vitest';
import type { TraceFrame } from '@/lib/trace';
import type { Diagnostic } from '@/lib/types';
import { collectProblems, countLabel, problemMarkers } from '@/src/utils/problems';

const error = (line: number, message: string, extra: Partial<Diagnostic> = {}): Diagnostic => ({ line, token: '', severity: 'error', message, ...extra });
const warning = (line: number, message: string, extra: Partial<Diagnostic> = {}): Diagnostic => ({ ...error(line, message, extra), severity: 'warning' });

const frame = (line: number, extra: Partial<TraceFrame> = {}): TraceFrame => ({
  step: 1, line_number: line, event: 'assign', stack_vars: [], nodes: [], edges: [], cursors: [], call_stack: ['main'], stdout_delta: '',
  annotation: { title: '', explanation: '' }, ...extra,
});
const local = (name: string, value: string): TraceFrame['stack_vars'][number] => ({ frame: 'main', frame_depth: 0, name, type: 'int', address: `0x${name}`, value });

const compile = (source: string, ...diagnostics: Diagnostic[]) => collectProblems({ source, diagnostics, frames: [] });
const run = (source: string, ...frames: TraceFrame[]) => collectProblems({ source, diagnostics: [], frames });

describe('compiler problems', () => {
  it('puts a missing semicolon on the line that lacks it', () => {
    const [found] = compile('int x = 5\nint y = 6;', error(2, "expected ',' or ';' before 'int'"));
    expect(found).toMatchObject({ line: 1, kind: 'syntax', before: 'int x = 5', after: 'int x = 5;' });
  });

  it('knows a struct definition needs a semicolon', () => {
    const [found] = compile('struct P { int x; }\nint main(void) {', error(2, "expected ';', identifier or '(' before 'int'"));
    expect(found).toMatchObject({ line: 1, title: 'Missing semicolon after the struct }', after: 'struct P { int x; };' });
  });

  it('suggests a comma, not the bracket GCC proposes, between two values', () => {
    const [found] = compile('printf("%d sum" sum);', error(1, "expected ')' before 'sum'", { suggestion: 'printf("%d sum") sum);' }));
    expect(found.title).toMatch(/comma/);
    expect(found.after).toBe('printf("%d sum", sum);');
  });

  it('shows the corrected line GCC suggests', () => {
    const [found] = compile('if (x > 3 {', error(1, "expected ')' before '{' token", { suggestion: 'if (x > 3) {' }));
    expect(found).toMatchObject({ title: 'Missing closing bracket )', after: 'if (x > 3) {' });
  });

  it('turns = in a condition into ==', () => {
    const [found] = compile('if (x = 5)', warning(1, 'suggest parentheses around assignment used as truth value [-Wparentheses]'));
    expect(found).toMatchObject({ kind: 'logic', severity: 'warning', after: 'if (x == 5)' });
  });

  it('explains a program without main', () => {
    expect(compile('int f(void) { return 1; }', error(1, "undefined reference to 'main'"))[0].title).toBe('The program has no main()');
  });

  it('still shows a message it has no rule for', () => {
    const [found] = compile('x', error(1, 'some brand new complaint'));
    expect(found).toMatchObject({ title: 'Some brand new complaint', compiler: 'some brand new complaint' });
    expect(found.fix.length).toBeGreaterThan(0);
  });

  it('leaves out run-time findings and "never used" while the code does not compile', () => {
    const found = collectProblems({
      source: 'a\nb',
      diagnostics: [warning(1, "unused variable 'q'"), error(2, "'b' undeclared (first use in this function)")],
      frames: [frame(1, { ub_warning: "Following the NULL pointer 'p'" })],
    });
    expect(found.map((item) => item.line)).toEqual([2]);
  });
});

describe('run-time problems', () => {
  it('explains an index one past the end, once for the whole loop', () => {
    const bad = { ub_warning: "Index 5 is outside the array 'a' (valid: 0 to 4)" };
    const found = run('s += a[i];', frame(1), frame(1, bad), frame(1, bad));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'error', kind: 'runtime', step: 2, title: 'Index 5 is outside the array a' });
    expect(found[0].fix[0]).toContain('<');
  });

  it('names the NULL pointer behind a crash', () => {
    const found = run('p->next->data = 1;', frame(1, { event: 'fault', checkpoint_tag: 'crash:SIGSEGV', ub_warning: "Following the NULL pointer 'p->next'" }));
    expect(found.map((item) => item.title)).toEqual(['p->next is NULL here']);
  });

  it('names the variable that is 0 in a division', () => {
    const [found] = run('int r = total / n;', frame(1, { event: 'fault', checkpoint_tag: 'crash:SIGFPE', stack_vars: [local('n', '0')] }));
    expect(found.title).toBe('Division by zero');
    expect(found.happened).toContain('n is 0');
  });

  it('finds the loop that never ends and what stands still in it', () => {
    const passes = Array.from({ length: 10 }, () => frame(1, { event: 'loop', stack_vars: [local('i', '0')] }));
    passes[9] = { ...passes[9], checkpoint_tag: 'limit:steps' };
    const [found] = run('while (i < 5) {\n  s++;\n}', ...passes);
    expect(found).toMatchObject({ title: 'This loop never ends', line: 1, severity: 'error' });
    expect(found.happened).toContain('i stayed 0');
  });

  it('only warns when a long run is making progress', () => {
    const passes = Array.from({ length: 10 }, (_, i) => frame(1, { event: 'loop', stack_vars: [local('i', String(i))] }));
    passes[9] = { ...passes[9], checkpoint_tag: 'limit:steps' };
    expect(run('while (i < 5000) {', ...passes)[0]).toMatchObject({ title: 'The program did not finish', severity: 'warning' });
  });

  it('explains recursion without an end', () => {
    const [found] = run('return n * fact(n - 1);', frame(1, { checkpoint_tag: 'limit:depth', call_stack: ['main', ...Array(255).fill('fact')] }));
    expect(found.title).toBe('fact() never stops calling itself');
  });

  it('reports a leak as a tip that never prompts or underlines', () => {
    const node = { id: '0x8000', type: 'int', region: 'heap' as const, freed: false, fields: [] };
    const found = run('int *p = malloc(4);\n}', frame(1, { nodes: [node] }), frame(2, { event: 'return', nodes: [node] }));
    expect(found.map((item) => item.severity)).toEqual(['tip']);
    expect(countLabel(found)).toBe('');
    expect(problemMarkers(found)).toEqual([]);
  });

  it('says nothing about a clean run', () => {
    expect(run('return 0;', frame(1, { event: 'return' }))).toEqual([]);
  });
});
