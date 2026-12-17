import type { FrameNode, TraceFrame } from '@/lib/trace';

/**
 * Plain facts about what one step changed (variables, heap nodes, pointers, output), and a
 * compact memory summary, so the narration and the tutor talk about what really happened.
 * Pure.
 */

/** "Node(data 20)": a node's type (or label) plus its first non-pointer field, readable aloud. */
export function nodeLabel(node: FrameNode | undefined): string {
  if (!node) return 'unknown memory';
  const name = node.label ?? node.type;
  const scalar = node.fields.find((field) => !field.pointer && !/^\[\d+\]$/.test(field.name));
  return scalar ? `${name}(${scalar.name} ${scalar.value})` : name;
}

export function describeChanges(frame: TraceFrame | undefined, previous: TraceFrame | undefined): string[] {
  if (!frame) return [];
  const facts: string[] = [];
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  const before = new Map((previous?.nodes ?? []).map((node) => [node.id, node]));
  const target = (id: string | null) => (id ? nodeLabel(nodes.get(id) ?? before.get(id)) : 'NULL');

  const oldVars = new Map((previous?.stack_vars ?? []).map((local) => [`${local.frame}:${local.name}`, local]));
  for (const local of frame.stack_vars) {
    const old = oldVars.get(`${local.frame}:${local.name}`);
    const pointsAtNode = nodes.has(local.value);
    if (!old) facts.push(`new variable ${local.name} (${local.type}) = ${pointsAtNode ? target(local.value) : local.value}`);
    else if (old.value !== local.value) {
      facts.push(
        pointsAtNode || local.value === 'NULL'
          ? `${local.name} now points to ${target(local.value === 'NULL' ? null : local.value)}`
          : `${local.name} changed from ${old.value} to ${local.value}`,
      );
    }
  }

  for (const node of frame.nodes) {
    const old = before.get(node.id);
    if (!old && node.region === 'heap') facts.push(`malloc created a new ${nodeLabel(node)}`);
    else if (old && !old.freed && node.freed) facts.push(`${nodeLabel(old)} was freed`);
    else if (old) {
      for (const field of node.fields) {
        const prior = old.fields.find((item) => item.name === field.name);
        if (prior && prior.value !== field.value && !field.pointer) facts.push(`${nodeLabel(node)}: ${field.name} became ${field.value}`);
      }
    }
  }

  const oldEdges = new Map((previous?.edges ?? []).map((edge) => [`${edge.from}:${edge.field}`, edge.to]));
  for (const edge of frame.edges) {
    const key = `${edge.from}:${edge.field}`;
    if (oldEdges.has(key) && oldEdges.get(key) !== edge.to) {
      facts.push(`${nodeLabel(nodes.get(edge.from))}.${edge.field} now points to ${target(edge.to)}`);
    }
  }

  if (frame.stdout_delta) facts.push(`printed "${frame.stdout_delta.trim()}"`);
  if (frame.checkpoint_tag?.startsWith('crash')) facts.push(`the program crashed (${frame.checkpoint_tag})`);
  return facts.slice(0, 8);
}

/**
 * What Alex says right after the student types a value at scanf: the value and where it landed,
 * read from the step that consumed it (e.g. "You entered 21, so n now holds 21.").
 */
export function inputReadLine(value: string, facts: string[]): string {
  const typed = value.trim();
  const said = typed ? `You entered ${typed}` : 'You pressed Enter';
  for (const fact of facts) {
    const changed = /^(\w+) changed from .+ to (.+)$/.exec(fact);
    if (changed) return `${said}, so ${changed[1]} now holds ${changed[2]}.`;
    const created = /^new variable (\w+) \([^)]*\) = (.+)$/.exec(fact);
    if (created) return `${said}, so ${created[1]} now holds ${created[2]}.`;
  }
  return `${said}. The program reads it and carries on.`;
}

/** Compact, readable memory state for the tutor: variables by frame, then heap nodes. */
export function summarizeMemory(frame: TraceFrame | undefined): string {
  if (!frame) return '(no memory snapshot)';
  const nodes = new Map(frame.nodes.map((node) => [node.id, node]));
  const value = (raw: string) => (nodes.has(raw) ? `-> ${nodeLabel(nodes.get(raw))}` : raw);
  const vars = frame.stack_vars.slice(-24).map((local) => `${local.frame}.${local.name} (${local.type}) = ${value(local.value)}`);
  const heap = frame.nodes
    .filter((node) => node.region === 'heap')
    .slice(0, 16)
    .map((node) => {
      const fields = node.fields.map((field) => `${field.name}=${value(field.value)}`).join(', ');
      return `${nodeLabel(node)}${node.freed ? ' [freed]' : ''}: ${fields}`;
    });
  return ['Variables:', ...vars, heap.length ? 'Heap:' : '', ...heap].filter(Boolean).join('\n').slice(0, 2_500);
}

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double',
  'else', 'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long',
  'register', 'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'struct',
  'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while',
  '_Bool', '_Complex', '_Imaginary', 'NULL', 'true', 'false', 'bool',
]);

/** Strips C line (`//`) and block (`/* ... *\/`) comments while preserving string/char literals. */
export function stripCComments(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < source.length) {
        const c = source[i];
        out += c;
        i += 1;
        if (c === '\\' && i < source.length) {
          out += source[i];
          i += 1;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i = Math.min(source.length, i + 2);
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Extracts non-keyword C identifiers referenced in a code snippet (ignoring comments and literals). */
export function extractCIdentifiers(snippet: string): Set<string> {
  const noComments = stripCComments(snippet);
  const noLiterals = noComments.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  const ids = new Set<string>();
  const matches = noLiterals.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g);
  for (const match of matches) {
    const token = match[1];
    if (!C_KEYWORDS.has(token)) ids.add(token);
  }
  return ids;
}

/** Summarizes variables, heap nodes, and pointer mutations between pass entry and exit snapshots. */
export function describePassChanges(exitFrame: TraceFrame, entryFrame: TraceFrame | null): string[] {
  return describeChanges(exitFrame, entryFrame ?? undefined);
}
