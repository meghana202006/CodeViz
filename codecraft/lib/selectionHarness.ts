/**
 * Visualize Selection for code that cannot run on its own (no main(), or a snippet that does not
 * compile alone): builds runnable sources around the selection and maps the trace back to the
 * user's line numbers, so the editor, the projection and the narration all line up.
 */

export type Harness = { mode: 'helper_driver' | 'wrap_in_main'; preamble: string; driver: string };

/** A runnable source plus, for each of its lines (index = line - 1), the user's line or null (glue). */
export type HarnessCandidate = { label: string; source: string; lineMap: (number | null)[] };

type Piece = { text: string; from?: number };

function assemble(label: string, pieces: Piece[]): HarnessCandidate {
  const lines: string[] = [];
  const lineMap: (number | null)[] = [];
  for (const piece of pieces) {
    if (!piece.text) continue;
    piece.text.split('\n').forEach((line, k) => {
      lines.push(line);
      lineMap.push(piece.from !== undefined ? piece.from + k : null);
    });
  }
  return { label, source: `${lines.join('\n')}\n`, lineMap };
}

function driverMain(driver: string): string {
  return /\bmain\s*\(/.test(driver) ? driver : `int main(void) {\n${driver}\n  return 0;\n}`;
}

/**
 * Sources to try, best first:
 * 1. In place (file without main): the whole file stays on its own lines, so helpers the
 *    selection calls and every type are there. A function gets a driver main appended; loose
 *    statements are wrapped in a main right where they are.
 * 2. Minimal: only includes/types plus the selection and the driver (when the rest of the file
 *    does not compile).
 */
export function buildHarnessCandidates(options: {
  fullCode: string;
  definitions: string;
  startLine: number;
  endLine: number;
  harness: Harness;
  hasMain: boolean;
}): HarnessCandidate[] {
  const { fullCode, definitions, startLine, endLine, harness, hasMain } = options;
  const fileLines = fullCode.replace(/\n$/, '').split('\n');
  const last = Math.min(endLine, fileLines.length);
  const snippet = fileLines.slice(startLine - 1, last).join('\n');
  const before = fileLines.slice(0, startLine - 1).join('\n');
  const after = fileLines.slice(last).join('\n');
  const out: HarnessCandidate[] = [];

  if (harness.mode === 'helper_driver') {
    const driver = driverMain(harness.driver);
    // The file's own main never reaches the selection: rename it out of the way and call the
    // selected function from a driver main, with every helper and type still in place.
    if (hasMain) {
      out.push(assemble('renamed-main', [
        { text: '#define main __cc_user_main' }, { text: fileLines.join('\n'), from: 1 }, { text: '#undef main' }, { text: driver },
      ]));
    }
    if (!hasMain) out.push(assemble('in-place', [{ text: fileLines.join('\n'), from: 1 }, { text: driver }]));
    out.push(assemble('minimal', [{ text: definitions }, { text: snippet, from: startLine }, { text: driver }]));
    return out;
  }

  const opener = (preamble: string) => `int main(void) {${preamble.trim() ? `\n${preamble}` : ''}`;
  const open = opener(harness.preamble);
  const close = `${harness.driver.trim() || 'return 0;'}\n}`;
  if (!hasMain) {
    // The file's own globals first: a preamble written for the minimal form would shadow them.
    const inPlace = (label: string, start: string) => assemble(label, [
      { text: before, from: 1 }, { text: start }, { text: snippet, from: startLine }, { text: close }, { text: after, from: last + 1 },
    ]);
    out.push(inPlace('in-place', opener('')));
    if (harness.preamble.trim()) out.push(inPlace('in-place-preamble', open));
  }
  out.push(assemble('minimal', [{ text: definitions }, { text: open }, { text: snippet, from: startLine }, { text: close }]));
  return out;
}

/** True when some step of the trace ran one of the selected lines. */
export function selectionReached(trace: unknown, range: { startLine: number; endLine: number }): boolean {
  return Array.isArray(trace) && trace.some((step) => isObj(step) && typeof step.line === 'number'
    && step.line >= range.startLine && step.line <= range.endLine);
}

/**
 * The top-level function definition (not main) that contains the selected lines, from its signature
 * to its closing brace. A selection inside a function (the loop of `reverse`) is driven by calling
 * the whole function; the projection still shows only the selected lines.
 */
export function enclosingFunction(code: string, startLine: number, endLine: number): { startLine: number; endLine: number; name: string } | null {
  let line = 1;
  let depth = 0;
  let header = '';
  let headerLine = 0;
  let open: { line: number; header: string; headerLine: number } | null = null;
  let lineStart = true;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '\n') { line += 1; lineStart = true; if (depth === 0) header += ' '; continue; }
    // Preprocessor lines at file scope are not part of any header.
    if (lineStart && depth === 0 && ch === '#') {
      while (i + 1 < code.length && code[i + 1] !== '\n') i += 1;
      continue;
    }
    if (!/\s/.test(ch)) lineStart = false;
    if (ch === '/' && next === '/') { while (i + 1 < code.length && code[i + 1] !== '\n') i += 1; continue; }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) { if (code[i] === '\n') line += 1; i += 1; }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i += 1;
      while (i < code.length && code[i] !== ch) { if (code[i] === '\\') i += 1; i += 1; }
      if (depth === 0) header += 'x';
      continue;
    }
    if (depth === 0) {
      if (ch === '{') { open = { line, header, headerLine }; depth = 1; continue; }
      if (ch === ';' || ch === '}') { header = ''; headerLine = 0; continue; }
      if (!/\s/.test(ch) && !headerLine) headerLine = line;
      header += ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && open) {
        const name = /([A-Za-z_]\w*)\s*\([^()]*\)\s*$/.exec(open.header.trim())?.[1];
        const from = open.headerLine || open.line;
        if (name && name !== 'main' && !['if', 'while', 'for', 'switch'].includes(name) && startLine >= from && endLine <= line) {
          return { startLine: from, endLine: line, name };
        }
        open = null;
        header = '';
        headerLine = 0;
      }
    }
  }
  return null;
}

type Json = Record<string, unknown>;
const isObj = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Maps a tracer payload from the harness source back to the user's lines. Steps on glue lines
 * (the driver building sample data, the wrapper main) are dropped: every frame is a full memory
 * snapshot, so the first kept step already shows the sample data. Returns null when no step is left.
 */
export type RemapOptions = {
  /** The learner typed the inputs (seed driver): never call them sample data. */
  typed?: boolean;
  /**
   * The driver stores the result (`seed_head = push_front(...)`): keep the first glue step after the
   * function returned, on this line, so the caller's pointer is seen taking the returned node.
   */
  afterReturn?: { line: number; title: string; detail: string };
  /** Driver variables in main are shown without this prefix (`seed_head` → `head`). */
  driverPrefix?: string;
};

export function remapHarnessPayload(payload: Json, lineMap: (number | null)[], options: RemapOptions = {}): Json | null {
  const { typed = false, afterReturn, driverPrefix } = options;
  const map = (line: unknown): number | null => (typeof line === 'number' && line >= 1 ? lineMap[line - 1] ?? null : null);
  const trace = Array.isArray(payload.trace) ? payload.trace : [];
  const frames = Array.isArray(payload.frames) && payload.frames.length === trace.length ? payload.frames : null;

  const keptTrace: unknown[] = [];
  const keptFrames: unknown[] = [];
  // The tracer names the harness line in this title; say the user's line instead.
  const inputTitle = (title: unknown, line: number) =>
    (typeof title === 'string' && /^Waiting for input on line \d+$/.test(title) ? `Waiting for input on line ${line}` : title);
  const strip = (name: unknown) => (driverPrefix && typeof name === 'string' && name.startsWith(driverPrefix) ? name.slice(driverPrefix.length) : name);
  let returned = false;
  trace.forEach((step, i) => {
    if (!isObj(step)) return;
    let line = map(step.line);
    let note: { title: string; detail: string } | undefined;
    if (line === null) {
      // Only the first glue step once the function is back in main (call stack of one).
      const stack = frames && isObj(frames[i]) && Array.isArray(frames[i].call_stack) ? frames[i].call_stack : [];
      if (!afterReturn || returned || !keptTrace.length || stack.length !== 1) return;
      returned = true;
      line = afterReturn.line;
      note = { title: afterReturn.title, detail: afterReturn.detail };
    }
    const stepFrames = driverPrefix && Array.isArray(step.frames)
      ? step.frames.map((f) => (isObj(f) && f.fn === 'main' && Array.isArray(f.vars)
        ? { ...f, vars: f.vars.map((v) => (isObj(v) ? { ...v, name: strip(v.name) } : v)) }
        : f))
      : step.frames;
    keptTrace.push({
      ...step, line, title: note?.title ?? inputTitle(step.title, line), ...(note ? { detail: note.detail } : {}),
      ...(stepFrames !== undefined ? { frames: stepFrames } : {}),
    });
    if (!frames) return;
    const frame = frames[i];
    if (!isObj(frame)) return;
    const annotation = note
      ? { title: note.title, explanation: note.detail }
      : isObj(frame.annotation) ? { ...frame.annotation, title: inputTitle(frame.annotation.title, line) } : frame.annotation;
    const at = line;
    const stackVars = driverPrefix && Array.isArray(frame.stack_vars)
      ? frame.stack_vars.map((v) => (isObj(v) && v.frame === 'main' ?{ ...v, name: strip(v.name) } : v))
      : frame.stack_vars;
    const nodes = Array.isArray(frame.nodes)
      ? frame.nodes.map((node) => (isObj(node) && typeof node.alloc_line === 'number' ? { ...node, alloc_line: map(node.alloc_line) ?? at } : node))
      : frame.nodes;
    const issue = isObj(frame.issue) ? { ...frame.issue, line: map(frame.issue.line) ?? at } : undefined;
    keptFrames.push({
      ...frame, step: keptFrames.length, line_number: at, nodes, annotation,
      ...(stackVars !== undefined ? { stack_vars: stackVars } : {}), ...(issue ? { issue } : {}),
    });
  });
  if (!keptTrace.length) return null;
  // The first kept step was described against the hidden driver step before it ("malloc creates
  // a node..."): say what it really is when glue was dropped.
  const firstFrame = keptFrames[0] as Json | undefined;
  if (keptTrace.length < trace.length && isObj(keptTrace[0])) {
    const stack = isObj(firstFrame) && Array.isArray(firstFrame.call_stack) ? firstFrame.call_stack : [];
    const fn = typeof stack[stack.length - 1] === 'string' ? (stack[stack.length - 1] as string) : '';
    // `typed`: the learner's own inputs (seed driver), never called sample data.
    const what = typed ? 'your inputs' : 'the sample data';
    const title = fn && fn !== 'main' ? `${fn}() starts with ${what}` : 'The selected code starts';
    const detail = typed
      ? 'Your inputs are already in memory; the steps that built them are hidden.'
      : 'The sample data it works on is already in memory; the steps that built it are hidden.';
    keptTrace[0] = { ...keptTrace[0], title, detail };
    if (isObj(firstFrame)) keptFrames[0] = { ...firstFrame, annotation: { title, explanation: detail } };
  }

  const diagnostics = Array.isArray(payload.diagnostics)
    ? payload.diagnostics.flatMap((d) => {
      if (!isObj(d)) return [];
      const line = map(d.line);
      return line === null ? [] : [{ ...d, line }];
    })
    : [];
  const out: Json = { ...payload, trace: keptTrace, diagnostics };
  if (frames) out.frames = keptFrames;
  else delete out.frames;
  if (typeof payload.inputLine === 'number') {
    const inputLine = map(payload.inputLine);
    if (inputLine === null) { delete out.inputLine; delete out.needsInput; } else out.inputLine = inputLine;
  }
  return out;
}

/** First and last step (0-based) on the selected lines: the playback window. Null when none ran. */
export function selectionWindow(trace: unknown, range: { startLine: number; endLine: number }): { start: number; end: number } | null {
  if (!Array.isArray(trace)) return null;
  let start = -1;
  let end = -1;
  trace.forEach((step, i) => {
    if (!isObj(step) || typeof step.line !== 'number' || step.line < range.startLine || step.line > range.endLine) return;
    if (start < 0) start = i;
    end = i;
  });
  return start < 0 ? null : { start, end };
}
