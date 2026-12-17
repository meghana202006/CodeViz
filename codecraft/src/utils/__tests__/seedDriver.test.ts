import { describe, expect, it } from 'vitest';
import { buildSeedDriver, describeSeeds, isTypeable, listItems, needsInputs, returnTarget, seedFields, SeedError, type FunctionInfo, type SeedKind } from '@/lib/seedDriver';
import { parseRunTracePayload } from '@/src/utils/runTrace';

const list: FunctionInfo = {
  name: 'reverse', line: 9, end_line: 18, returns: 'Node *',
  params: [{ name: 'head', type: 'Node *', kind: 'list', struct: 'Node', key: 'data', links: ['next'] }],
};
const sort: FunctionInfo = {
  name: 'bubble', line: 1, end_line: 5, returns: 'void',
  params: [{ name: 'a', type: 'int *', kind: 'array', elem: 'int' }, { name: 'n', type: 'int', kind: 'int' }],
};

describe('seedFields', () => {
  it('fills in nothing: every input is required, a length after an array may follow it', () => {
    expect(seedFields(sort).map((f) => [f.name, f.required, f.derived ?? false])).toEqual([['a', true, false], ['n', false, true]]);
    expect(seedFields(sort)[1].hint).toBe('leave empty for the length of a');
    expect(seedFields(list)[0].required).toBe(true);
    for (const field of [...seedFields(sort), ...seedFields(list)]) expect(field).not.toHaveProperty('auto');
  });

  it('does not ask for struct values or other pointers', () => {
    const fn: FunctionInfo = {
      name: 'f', line: 1, end_line: 1, returns: 'void',
      params: [{ name: 'q', type: 'Queue', kind: 'struct', struct: 'Queue' }, { name: 'p', type: 'void *', kind: 'pointer' }],
    };
    expect(seedFields(fn).map((f) => f.required)).toEqual([false, false]);
    expect(needsInputs(fn)).toBe(false);
    expect(needsInputs(sort)).toBe(true);
    expect(needsInputs({ ...sort, params: [] })).toBe(false);
  });
});

describe('buildSeedDriver', () => {
  it('builds a linked list head first and calls the function', () => {
    const driver = buildSeedDriver(list, { head: '7, 8' });
    expect(driver).toContain('Node *seed_head = NULL;');
    // Built from the tail, so the head holds 7.
    expect(driver.indexOf('cc_n->data = 8')).toBeLessThan(driver.indexOf('cc_n->data = 7'));
    // reverse returns the new head: stored back, as a caller would.
    expect(driver).toContain('  seed_head = reverse(seed_head);');
  });

  it('stores the result only for a list or tree passed by value whose type the function returns', () => {
    const pushFront: FunctionInfo = {
      name: 'push_front', line: 9, end_line: 14, returns: 'Node *',
      params: [list.params[0], { name: 'value', type: 'int', kind: 'int' }],
    };
    expect(returnTarget(pushFront)).toBe('head');
    expect(buildSeedDriver(pushFront, { head: '10 -> 20', value: '5' })).toContain('  seed_head = push_front(seed_head, seed_value);');
    expect(returnTarget({ ...pushFront, returns: 'void' })).toBeNull();
    expect(returnTarget({ ...pushFront, returns: 'int' })).toBeNull();
    // Passed as Node ** the function updates the caller itself.
    expect(returnTarget({ ...pushFront, params: [{ ...list.params[0], type: 'Node **', ref: true }] })).toBeNull();
  });

  it('never makes a value up: every required input left empty is named', () => {
    expect(() => buildSeedDriver(sort)).toThrow('Enter a value for "a" to run bubble().');
    expect(() => buildSeedDriver(sort, { a: '   ' })).toThrow(SeedError);
    const two: FunctionInfo = { ...sort, params: [...sort.params, { name: 'key', type: 'int', kind: 'int' }] };
    expect(() => buildSeedDriver(two, { n: '3' })).toThrow('Enter values for "a", "key" to run bubble().');
    // A function with nothing to type runs as it is.
    expect(buildSeedDriver({ name: 'g', line: 1, end_line: 1, returns: 'void', params: [] })).toContain('  g();');
  });

  it('inserts tree keys as a BST and passes a head by address for Node **', () => {
    const tree: FunctionInfo = {
      name: 'push', line: 1, end_line: 3, returns: 'void',
      params: [
        { name: 'root', type: 'struct T **', kind: 'tree', struct: 'struct T', key: 'key', links: ['left', 'right'], ref: true },
        { name: 'v', type: 'int', kind: 'int' },
      ],
    };
    const driver = buildSeedDriver(tree, { root: '50, 30', v: '9' });
    expect(driver).toContain('if (30 < cc_p->key)');
    expect(driver).toContain('push(&seed_root, seed_v);');
  });

  it('rejects values that are not numbers, with a message for the learner', () => {
    expect(() => buildSeedDriver(list, { head: '1, x' })).toThrow(SeedError);
    expect(() => buildSeedDriver(sort, { a: '1, 2', n: '2.5' })).toThrow('"n" needs a whole number');
  });

  it('escapes strings and chars', () => {
    const fn: FunctionInfo = {
      name: 'f', line: 1, end_line: 1, returns: 'int',
      params: [{ name: 's', type: 'const char *', kind: 'string' }, { name: 'c', type: 'char', kind: 'char' }],
    };
    expect(buildSeedDriver(fn, { s: String.raw`say "hi"\ `, c: 'x' })).toContain(String.raw`char seed_s[] = "say \"hi\"\\ ";`);
    expect(buildSeedDriver(fn, { s: 'a', c: "'" })).toContain(String.raw`char seed_c = '\'';`);
  });
});

describe('string seeds', () => {
  const infixToPostfix: FunctionInfo = {
    name: 'infixToPostfix', line: 7, end_line: 18, returns: 'void',
    params: [{ name: 'infix', type: 'char *', kind: 'string' }, { name: 'postfix', type: 'char *', kind: 'string' }],
  };
  const str = (name: string, type = 'char *'): FunctionInfo => ({
    name: 'f', line: 1, end_line: 1, returns: 'int', params: [{ name, type, kind: 'string' }],
  });

  it('asks for the infix expression and gives its output an empty buffer', () => {
    const [infix, postfix] = seedFields(infixToPostfix);
    expect(infix).toMatchObject({ required: true });
    expect(postfix).toMatchObject({ required: false, output: true, hint: 'output buffer, starts empty' });
    expect(() => buildSeedDriver(infixToPostfix)).toThrow('Enter a value for "infix"');
    const driver = buildSeedDriver(infixToPostfix, { infix: 'a+b*(c-d)' });
    expect(driver).toContain('char seed_infix[] = "a+b*(c-d)";');
    // Twice the infix length plus one: room for a postfix written with spaces between tokens.
    expect(driver).toContain('char seed_postfix[19] = "";');
    expect(driver).toContain('infixToPostfix(seed_infix, seed_postfix);');
    expect(describeSeeds(infixToPostfix, { infix: 'a+b*(c-d)' })).toBe('infix = "a+b*(c-d)", postfix = empty buffer');
  });

  it('keeps the output buffer in bounds for a long typed expression', () => {
    const expression = 'a+b*(c-d)/e^f-(g+h)*i+j*k-l/m+n*(o-p)+q*r-s/t+u*v-w/x+y*z-(a+b)*(c+d)';
    const driver = buildSeedDriver(infixToPostfix, { infix: expression });
    expect(driver).toContain(`char seed_infix[] = "${expression}";`);
    expect(driver).toContain(`char seed_postfix[${2 * expression.length + 1}] = "";`);
    expect(buildSeedDriver(infixToPostfix, { infix: 'a+b' })).toContain('char seed_postfix[16] = "";');
  });

  it('asks for a postfix that comes first: it is the input to evaluate', () => {
    expect(seedFields(str('postfix'))[0]).toMatchObject({ required: true });
    expect(seedFields(str('postfix'))[0].output).toBeUndefined();
  });

  it('reads output names as buffers unless they are const', () => {
    expect(seedFields(str('result'))[0]).toMatchObject({ output: true, required: false });
    expect(seedFields(str('result', 'const char *'))[0]).toMatchObject({ required: true });
    expect(seedFields(str('s'))[0].required).toBe(true);
  });

  it('gives an empty length after a string that string length', () => {
    const reverse: FunctionInfo = {
      name: 'reverse', line: 1, end_line: 1, returns: 'void',
      params: [{ name: 's', type: 'char *', kind: 'string' }, { name: 'n', type: 'int', kind: 'int' }],
    };
    expect(seedFields(reverse)[1]).toMatchObject({ required: false, derived: true });
    expect(buildSeedDriver(reverse, { s: 'abc' })).toContain('int seed_n = 3;');
  });
});

describe('parseRunTracePayload: run-to-line', () => {
  it('reads a needs_seed reply', () => {
    const result = parseRunTracePayload({
      success: false, status: 'needs_seed', function: 'reverse', line: 9,
      params: [{ name: 'head', type: 'Node *', kind: 'list', hint: 'node values', required: true }],
    }, true);
    expect(result.success).toBe(false);
    expect(result.needsSeed?.function).toBe('reverse');
    expect(result.needsSeed?.params[0].required).toBe(true);
    expect(result.needsSeed?.error).toBeUndefined();
  });
});

describe('describeSeeds', () => {
  it('summarizes typed lists and arrays', () => {
    expect(describeSeeds(list, { head: '10, 20, 30' })).toBe('head = [10 -> 20 -> 30]');
  });

  it('keeps a length in step with a typed array', () => {
    expect(describeSeeds(sort, { a: '9, 2, 7' })).toBe('a = {9, 2, 7}, n = 3');
    expect(buildSeedDriver(sort, { a: '9, 2, 7' })).toContain('int seed_n = 3;');
    // A typed length is the learner's choice.
    expect(buildSeedDriver(sort, { a: '9, 2, 7', n: '2' })).toContain('int seed_n = 2;');
  });
});

describe('parseRunTracePayload: auto-seeded runs', () => {
  const step = { line: 3, title: 't', detail: 'd', frames: [], heap: [], out: [] };
  it('reads the seed banner data and the selection window', () => {
    const result = parseRunTracePayload({
      success: true, trace: [step, { ...step, line: 4 }, { ...step, line: 5 }],
      autoSeeded: true, seedSummary: 'stdin = 5 3', mockStdin: '5\n3\n', harnessCode: 'int main(void) {}',
      seed: { function: 'reverse', line: 9, params: [], values: { head: '1, 2' } },
      window: { start: 1, end: 2 },
    }, true);
    expect(result.seeded?.summary).toBe('stdin = 5 3');
    expect(result.seeded?.mockStdin).toBe('5\n3\n');
    expect(result.seeded?.seed?.values).toEqual({ head: '1, 2' });
    expect(result.window).toEqual({ start: 1, end: 2 });
  });

  it('ignores a window outside the trace and a run that was not seeded', () => {
    const result = parseRunTracePayload({ success: true, trace: [step], window: { start: 0, end: 4 } }, true);
    expect(result.window).toBeUndefined();
    expect(result.seeded).toBeUndefined();
    expect(parseRunTracePayload({ success: true, trace: [step], seedSummary: 'head = [7 -> 8]' }, true).seeded?.auto).toBe(false);
  });
});

describe('typed inputs in any common spelling', () => {
  it('reads lists as plain, JSON, C initializer or arrow lists', () => {
    for (const typed of ['9, 2, 7', '9 2 7', '[9, 2, 7]', '{9, 2, 7}', '(9,2,7)', '9 -> 2 -> 7', '[9,2,7]']) {
      expect(listItems(typed), typed).toEqual(['9', '2', '7']);
    }
    expect(listItems('10 <-> 20')).toEqual(['10', '20']);
    expect(listItems('[-3, 4]')).toEqual(['-3', '4']);
    expect(listItems('[]')).toEqual([]);
  });

  it('reads NULL as the end of a list, and NULL alone as the empty list', () => {
    expect(listItems('NULL')).toEqual([]);
    expect(listItems('null')).toEqual([]);
    expect(listItems('10 -> 20 -> NULL')).toEqual(['10', '20']);
    expect(buildSeedDriver(list, { head: 'NULL' })).toBe(buildSeedDriver(list, { head: '[]' }));
    expect(() => buildSeedDriver(list, { head: '10 -> NULL -> 20' })).toThrow(SeedError);
  });

  it('builds the same driver from [1, 2, 3] as from 1, 2, 3, with the length following it', () => {
    expect(buildSeedDriver(sort, { a: '[9, 2, 7]' })).toBe(buildSeedDriver(sort, { a: '9, 2, 7' }));
    expect(buildSeedDriver(sort, { a: '[9, 2, 7]' })).toContain('int seed_n = 3;');
    expect(describeSeeds(list, { head: '[7, 8]' })).toBe('head = [7 -> 8]');
    expect(describeSeeds(list, { head: '7 -> 8' })).toBe('head = [7 -> 8]');
  });

  it('explains broken or nested lists instead of building them', () => {
    expect(() => buildSeedDriver(sort, { a: '[1, 2' })).toThrow('"a" has a bracket that is not closed');
    expect(() => buildSeedDriver(sort, { a: '[[1, 2], [3]]' })).toThrow('"a" needs one flat list');
    expect(() => buildSeedDriver(sort, { a: '[1, x]' })).toThrow('"a" needs a whole number, got "x"');
  });

  it('takes the quotes off JSON strings and char literals', () => {
    const fn: FunctionInfo = {
      name: 'f', line: 1, end_line: 1, returns: 'int',
      params: [{ name: 'infix', type: 'char *', kind: 'string' }, { name: 'c', type: 'char', kind: 'char' }, { name: 'n', type: 'int', kind: 'int' }],
    };
    // Every field is required, so each call types all three; the one under test overrides.
    const all = { infix: 'x', c: 'y', n: '1' };
    const driver = buildSeedDriver(fn, { ...all, infix: '"a+b"', c: "'x'" });
    expect(driver).toContain('char seed_infix[] = "a+b";');
    expect(driver).toContain("char seed_c = 'x';");
    expect(buildSeedDriver(fn, { ...all, infix: String.raw`"say \"hi\"\tok"` })).toContain(String.raw`char seed_infix[] = "say \"hi\"\tok";`);
    expect(buildSeedDriver(fn, { ...all, c: String.raw`'\n'` })).toContain(String.raw`char seed_c = '\n';`);
    expect(buildSeedDriver(fn, { ...all, c: String.raw`'\0'` })).toContain(String.raw`char seed_c = '\000';`);
    // Unquoted text is taken as typed.
    expect(buildSeedDriver(fn, { ...all, infix: 'a+b' })).toContain('char seed_infix[] = "a+b";');
    expect(() => buildSeedDriver(fn, { ...all, infix: '"a"b"' })).toThrow('is a quoted string that is not valid');
    expect(() => buildSeedDriver(fn, { ...all, c: String.raw`'\q'` })).toThrow('is not an escape C knows');
  });

  it('gives a length after a quoted string the unquoted length', () => {
    const reverse: FunctionInfo = {
      name: 'reverse', line: 1, end_line: 1, returns: 'void',
      params: [{ name: 's', type: 'char *', kind: 'string' }, { name: 'n', type: 'int', kind: 'int' }],
    };
    expect(buildSeedDriver(reverse, { s: '"abcd"' })).toContain('int seed_n = 4;');
  });

  it('accepts true/false for a bool and rejects anything else', () => {
    const fn: FunctionInfo = { name: 'f', line: 1, end_line: 1, returns: 'void', params: [{ name: 'on', type: '_Bool', kind: 'bool' }] };
    expect(buildSeedDriver(fn, { on: 'true' })).toContain('seed_on = 1;');
    expect(buildSeedDriver(fn, { on: 'No' })).toContain('seed_on = 0;');
    expect(() => buildSeedDriver(fn, { on: 'maybe' })).toThrow('"on" needs true or false');
  });
});

describe('isTypeable', () => {
  it('asks for values the form can take, not struct values or other pointers', () => {
    expect(['int', 'string', 'array', 'list', 'tree'].every((kind) => isTypeable(kind as SeedKind))).toBe(true);
    expect(['struct', 'pointer', 'unknown'].some((kind) => isTypeable(kind as SeedKind))).toBe(false);
  });
});
