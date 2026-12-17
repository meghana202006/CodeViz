/**
 * Run-to-function: builds a driver `main()` that creates sample data for each parameter of the
 * target function (from values the learner typed, or auto-generated ones) and calls it.
 * Parameter shapes come from the tracer (`python -m tracer.cli --describe`, tracer/trace/params.py).
 */

export type SeedKind =
  | 'int' | 'float' | 'char' | 'bool' | 'string' | 'array'
  | 'list' | 'dlist' | 'tree' | 'struct_ptr' | 'struct' | 'pointer' | 'unknown';

export type SeedParam = {
  name: string;
  type: string;
  kind: SeedKind;
  /** Element type of an array parameter. */
  elem?: string;
  /** Struct spelling for list/tree/struct params (`Node`, `struct Tree`). */
  struct?: string;
  /** The struct's first integer field (the value each node holds). */
  key?: string | null;
  links?: string[];
  /** `Node **head`: pass the address of the seeded head. */
  ref?: boolean;
};

export type FunctionInfo = { name: string; line: number; end_line: number; returns: string; params: SeedParam[] };

/**
 * A parameter plus what the seed form shows for it. Nothing is ever made up: a `required` field must
 * be typed by the learner. The rest are not inputs: `output` marks a string the function writes into
 * (`postfix` in `infixToPostfix(infix, postfix)`, an empty buffer), `derived` a length that follows the
 * array or string before it when left empty, and struct values / other pointers are always zero / NULL.
 */
export type SeedField = SeedParam & { hint: string; required: boolean; output?: boolean; derived?: boolean };

const LENGTH_NAMES = /^(?:n|len|length|size|count|num|cnt|sz)$/i;

/** The smallest output buffer. Each cell is drawn, so buffers stay as small as is safe. */
export const MIN_OUTPUT_BUFFER = 16;

/** Sample text by parameter name, so an expression parser gets an expression and not a word. */
const NAMED_STRINGS: [RegExp, string][] = [
  [/^(?:infix|in_?fix|infix_?(?:exp|expr|str))$/i, 'a+b*(c-d)'],
  [/^(?:postfix|post|postfix_?(?:exp|expr|str))$/i, '23+4*'],
  [/^(?:prefix|pre|prefix_?(?:exp|expr|str))$/i, '*+234'],
  [/^(?:expr|exp|expression|eqn|equation|formula)$/i, '3+4*(2-1)'],
  [/^(?:paren|parens|parentheses|brackets?|braces?)$/i, '{[()]}'],
  [/^(?:bin|binary|bits)$/i, '1011'],
  [/^(?:num|digits|number)_?(?:str)?$/i, '12345'],
];

/** Names of strings a function fills in rather than reads. */
const OUTPUT_NAMES = /^(?:out|output|res|result|dest|dst|buf|buffer|ans|answer)(?:_?(?:str|buf))?$/i;
/** Expression names that are the result when another string comes before them (`infixToPostfix(infix, postfix)`). */
const RESULT_EXPRESSIONS = /^(?:postfix|prefix|infix|post|pre)(?:_?(?:exp|expr|str))?$/i;

/**
 * What a `char *` parameter gets: an empty output buffer, or sample text picked by its name.
 * `afterString`: another string parameter comes before this one.
 */
export function sampleString(name: string, type: string, afterString: boolean): { value: string; output: boolean } {
  const readOnly = /\bconst\b/.test(type);
  if (!readOnly && (OUTPUT_NAMES.test(name) || (afterString && RESULT_EXPRESSIONS.test(name)))) {
    return { value: '', output: true };
  }
  const named = NAMED_STRINGS.find(([pattern]) => pattern.test(name));
  return { value: named ? named[1] : 'hello', output: false };
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * The C declaration of a string seed. An input is sized to its text. An output buffer holds twice
 * the longest input string (a postfix written with spaces between tokens still fits), and at least
 * `MIN_OUTPUT_BUFFER`, so the function writing into it stays in bounds.
 */
export function stringBuffer(id: string, text: string, output: boolean, inputs: string[], literal: (text: string) => string): string {
  if (!output) return `char ${id}[] = ${literal(text)};`;
  const longest = Math.max(0, ...inputs.map(byteLength));
  const size = Math.max(MIN_OUTPUT_BUFFER, 2 * longest + 1, byteLength(text) + 1);
  return `char ${id}[${size}] = ${literal(text)};`;
}

const HINTS: Record<SeedKind, string> = {
  int: 'a whole number',
  float: 'a decimal number',
  char: 'one character',
  bool: 'true or false',
  string: 'text, or "quoted"',
  array: 'numbers: [ , , ] or a, b, c',
  list: 'head first: 10 -> 20, or NULL',
  dlist: 'head first: 10 <-> 20, or NULL',
  tree: 'keys, inserted as a BST: [ , , ]',
  struct_ptr: 'value of the key field',
  struct: 'zeroed struct',
  pointer: 'NULL',
  unknown: 'not supported: zero',
};

const CLOSER: Record<string, string> = { '[': ']', '{': '}', '(': ')' };

/**
 * The items of a typed list, in any of the spellings a learner reaches for: `1, 2, 3`, `1 2 3`,
 * `[1, 2, 3]` (JSON), `{1, 2, 3}` (a C initializer) or `10 -> 20 -> 30` (how the seed banner shows a list).
 * A list may end the way it does in C, `10 -> 20 -> NULL`, and `NULL` alone is the empty list.
 * Lenient: `checkedItems` reports what is wrong with a list before a driver is built from it.
 */
export function listItems(text: string): string[] {
  let body = text.trim();
  const closer = CLOSER[body[0]];
  if (closer && body.endsWith(closer)) body = body.slice(1, -1);
  const items = body.split(/\s*(?:<->|->|,)\s*|\s+/).map((part) => part.trim()).filter(Boolean);
  while (items.length && /^null$/i.test(items[items.length - 1])) items.pop();
  return items;
}

/** `listItems`, after checking the brackets: one flat list, every bracket closed. */
function checkedItems(param: SeedParam, raw: string): string[] {
  const text = raw.trim();
  const opens = (text.match(/[[{(]/g) ?? []).length;
  const closes = (text.match(/[\]})]/g) ?? []).length;
  if (opens !== closes) throw new SeedError(`"${param.name}" has a bracket that is not closed: "${raw}".`);
  if (opens > 1 || (opens === 1 && CLOSER[text[0]] !== text[text.length - 1])) {
    throw new SeedError(`"${param.name}" needs one flat list, such as [1, 2, 3]: got "${raw}".`);
  }
  return listItems(text);
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', '\\': '\\', "'": "'", '"': '"' };

/**
 * The text a learner meant: a JSON string (`"a+b"`, with `\n` and `\"` escapes) loses its quotes, a
 * char literal (`'x'`, `'\n'`) becomes its character. Anything else is taken as typed.
 */
function unquote(param: SeedParam, raw: string): string {
  const text = raw.trim();
  if (param.kind === 'string' && text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value === 'string') return value;
    } catch {
      throw new SeedError(`"${param.name}" is a quoted string that is not valid: ${raw}. Write a quote inside it as \\".`);
    }
  }
  if (param.kind === 'char') {
    const literal = /^'(\\.|[^\\'])'$/.exec(text);
    if (literal) {
      const body = literal[1];
      if (body.length === 1) return body;
      const escaped = ESCAPES[body[1]];
      if (escaped === undefined) throw new SeedError(`"${param.name}": ${text} is not an escape C knows. Try '\\n', '\\t' or '\\0'.`);
      return escaped;
    }
  }
  return raw;
}

export class SeedError extends Error {}

/** Kinds the seed form asks for; struct values and other pointers are always zero / NULL. */
export const isTypeable = (kind: SeedKind) => !['struct', 'pointer', 'unknown'].includes(kind);

/**
 * The form's fields: one per parameter, with no value filled in. Every typeable input is required,
 * except an output buffer and a length right after an array or string (it follows that one's size).
 */
export function seedFields(fn: FunctionInfo): SeedField[] {
  const fields: SeedField[] = [];
  fn.params.forEach((param, i) => {
    const previous = fields[i - 1];
    if (param.kind === 'string' && sampleString(param.name, param.type, fields.some((field) => field.kind === 'string')).output) {
      fields.push({ ...param, hint: 'output buffer, starts empty', required: false, output: true });
    } else if (param.kind === 'int' && (previous?.kind === 'array' || (previous?.kind === 'string' && !previous.output)) && LENGTH_NAMES.test(param.name)) {
      fields.push({ ...param, hint: `leave empty for the length of ${previous.name}`, required: false, derived: true });
    } else {
      fields.push({ ...param, hint: HINTS[param.kind], required: isTypeable(param.kind) });
    }
  });
  return fields;
}

/** True when the function cannot run until the learner types something. */
export const needsInputs = (fn: FunctionInfo) => seedFields(fn).some((field) => field.required);

/**
 * The value each parameter gets: what the learner typed. A required field left empty is an error
 * (nothing is made up). An empty `derived` length follows the array or string before it, so
 * `bubble(a, n)` with three typed items gets n = 3; an empty output is an empty buffer.
 */
function resolveSeeds(fn: FunctionInfo, seeds: Record<string, string>): (SeedField & { value: string })[] {
  const fields = seedFields(fn);
  const missing = fields.filter((field) => field.required && !seeds[field.name]?.trim()).map((field) => field.name);
  if (missing.length) {
    throw new SeedError(`Enter ${missing.length === 1 ? 'a value' : 'values'} for ${missing.map((name) => `"${name}"`).join(', ')} to run ${fn.name}().`);
  }
  return fields.map((param, i) => {
    const typed = seeds[param.name]?.trim();
    const previous = fields[i - 1];
    if (!typed && param.derived && previous) {
      const source = seeds[previous.name] ?? '';
      const size = previous.kind === 'array' ? listItems(source).length : unquote(previous, source).length;
      return { ...param, value: String(size) };
    }
    return { ...param, value: typed ? unquote(param, seeds[param.name]) : '' };
  });
}

/** One line for the seed banner: `head = [10 -> 20 -> 30], n = 5`. */
export function describeSeeds(fn: FunctionInfo, seeds: Record<string, string> = {}): string {
  return resolveSeeds(fn, seeds).map((param) => {
    const items = listItems(param.value);
    switch (param.kind) {
      case 'list': return `${param.name} = [${items.join(' -> ')}]`;
      case 'dlist': return `${param.name} = [${items.join(' <-> ')}]`;
      case 'tree': return `${param.name} = BST of ${items.join(', ')}`;
      case 'array': return `${param.name} = {${items.join(', ')}}`;
      case 'string': return param.output && !param.value ? `${param.name} = empty buffer` : `${param.name} = "${param.value}"`;
      case 'char': return `${param.name} = ${charLiteral(param.value)}`;
      case 'struct_ptr': return `${param.name} = one node (${items[0] ?? '0'})`;
      case 'struct': return `${param.name} = {0}`;
      case 'pointer': case 'unknown': return `${param.name} = ${/\*/.test(param.type) ? 'NULL' : '0'}`;
      default: return `${param.name} = ${param.value.trim()}`;
    }
  }).join(', ');
}

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const cType = (type: string) => type.replace(/\bconst\b/g, '').replace(/\s+/g, ' ').trim();
/** Control characters as C escapes, so the generated source never holds a raw tab, NUL or newline. */
const controlEscape = (ch: string) => (ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : `\\${ch.charCodeAt(0).toString(8).padStart(3, '0')}`);
const cString = (text: string) => `"${text.replace(/[\\"]/g, (ch) => `\\${ch}`).replace(/[\u0000-\u001f]/g, controlEscape)}"`;

/** A C char literal for the first character of `text` (`'a'` when empty). */
function charLiteral(text: string): string {
  const ch = text.length ? text[0] : 'a';
  if (ch === '\\' || ch === "'") return `'\\${ch}'`;
  return ch < ' ' ? `'${controlEscape(ch)}'` : `'${ch}'`;
}

function number(param: SeedParam, raw: string, integer: boolean): string {
  const value = raw.trim();
  if (!NUMBER.test(value) || (integer && !/^[-+]?\d+$/.test(value))) {
    throw new SeedError(`"${param.name}" needs ${integer ? 'a whole number' : 'a number'}, got "${raw}".`);
  }
  return value;
}

function numberList(param: SeedParam, raw: string, integer: boolean): string[] {
  return checkedItems(param, raw).map((item) => number(param, item, integer));
}

/**
 * Lines of the driver main and the argument each parameter passes. Values are validated, so the
 * generated C always compiles; an unusable value throws SeedError with a message for the learner.
 */
export function buildSeedDriver(fn: FunctionInfo, seeds: Record<string, string> = {}): string {
  const lines: string[] = [];
  const args: string[] = [];
  const resolved = resolveSeeds(fn, seeds);
  const inputStrings = resolved.filter((param) => param.kind === 'string' && !param.output).map((param) => param.value);
  resolved.forEach((param) => {
    const raw = param.value;
    const id = `seed_${param.name}`;
    switch (param.kind) {
      case 'int':
      case 'float':
        lines.push(`  ${cType(param.type)} ${id} = ${number(param, raw, param.kind === 'int')};`);
        args.push(id);
        break;
      case 'bool':
        if (!/^(?:1|0|true|false|yes|no)$/i.test(raw.trim())) throw new SeedError(`"${param.name}" needs true or false (1 or 0), got "${raw}".`);
        lines.push(`  ${cType(param.type)} ${id} = ${/^(?:1|true|yes)$/i.test(raw.trim()) ? 1 : 0};`);
        args.push(id);
        break;
      case 'char':
        lines.push(`  char ${id} = ${charLiteral(raw)};`);
        args.push(id);
        break;
      case 'string':
        lines.push(`  ${stringBuffer(id, raw, Boolean(param.output), inputStrings, cString)}`);
        args.push(id);
        break;
      case 'array': {
        const items = numberList(param, raw, !/float|double/.test(param.elem ?? ''));
        const elem = cType(param.elem ?? 'int');
        lines.push(items.length ? `  ${elem} ${id}[] = {${items.join(', ')}};` : `  ${elem} ${id}[1] = {0};`);
        args.push(id);
        break;
      }
      case 'list':
      case 'dlist':
      case 'tree':
      case 'struct_ptr': {
        const type = cType(param.struct ?? 'void');
        const items = numberList(param, raw, true);
        const setKey = (target: string, value: string) => (param.key ? ` ${target}->${param.key} = ${value};` : '');
        lines.push(`  ${type} *${id} = NULL;`);
        if (param.kind === 'struct_ptr') {
          lines.push(`  ${id} = calloc(1, sizeof(${type}));${items[0] ? setKey(id, items[0]) : ''}`);
        } else if (param.kind === 'tree') {
          const key = param.key;
          items.forEach((value) => {
            const node = `{ ${type} *cc_n = calloc(1, sizeof(${type}));${setKey('cc_n', value)}`;
            lines.push(key
              ? `  ${node} if (!${id}) ${id} = cc_n; else { ${type} *cc_p = ${id}; for (;;) { if (${value} < cc_p->${key}) { if (!cc_p->left) { cc_p->left = cc_n; break; } cc_p = cc_p->left; } else { if (!cc_p->right) { cc_p->right = cc_n; break; } cc_p = cc_p->right; } } } }`
              : `  ${node} if (!${id}) ${id} = cc_n; }`);
          });
        } else {
          const next = param.links?.includes('next') ? 'next' : (param.links?.[0] ?? 'next');
          [...items].reverse().forEach((value) => {
            const prev = param.kind === 'dlist' ? ` if (${id}) ${id}->prev = cc_n;` : '';
            lines.push(`  { ${type} *cc_n = calloc(1, sizeof(${type}));${setKey('cc_n', value)} cc_n->${next} = ${id};${prev} ${id} = cc_n; }`);
          });
        }
        args.push(param.ref ? `&${id}` : id);
        break;
      }
      case 'struct':
        lines.push(`  ${cType(param.struct ?? param.type)} ${id} = {0};`);
        args.push(id);
        break;
      default:
        args.push(/\*/.test(param.type) ? 'NULL' : '0');
    }
  });
  const target = returnTarget(fn);
  const call = `${fn.name}(${args.join(', ')})`;
  return ['int main(void) {', ...lines, `  ${target ? `seed_${target} = ${call}` : call};`, '  return 0;', '}'].join('\n');
}

const sameType = (a: string, b: string) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '');

/**
 * The parameter a call stores its result in, as a caller would: `head = push_front(head, 5)`,
 * `root = insert(root, 7)`. Only for a list or tree passed by value whose type the function returns.
 */
export function returnTarget(fn: FunctionInfo): string | null {
  const param = fn.params.find((item) => ['list', 'dlist', 'tree'].includes(item.kind) && !item.ref && sameType(item.type, fn.returns));
  return param ? param.name : null;
}
