import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import crypto from 'crypto';
import { synthesizeSelectionHarness, type SynthesizedHarness } from '@/lib/ai/gemini';
import { buildHarnessCandidates, enclosingFunction, remapHarnessPayload, selectionReached, selectionWindow } from '@/lib/selectionHarness';
import { buildSeedDriver, describeSeeds, needsInputs, returnTarget, seedFields, SeedError, type FunctionInfo } from '@/lib/seedDriver';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 12000;
const MAX_SOURCE_BYTES = 128 * 1024; // 128 KB limit
const MAX_STDIN_BYTES = 64 * 1024;
const TRACE_START_TAG = '__CODECRAFT_TRACE_START__';
const TRACE_END_TAG = '__CODECRAFT_TRACE_END__';

type SelectionPayload = {
  startLine: number;
  endLine: number;
  selectedText: string;
};

function readSelection(raw: unknown): SelectionPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.startLine !== 'number' ||
    typeof obj.endLine !== 'number' ||
    typeof obj.selectedText !== 'string' ||
    !obj.selectedText.trim()
  ) {
    return null;
  }
  const startLine = Math.max(1, Math.floor(Math.min(obj.startLine, obj.endLine)));
  const endLine = Math.max(startLine, Math.floor(Math.max(obj.startLine, obj.endLine)));
  return { startLine, endLine, selectedText: obj.selectedText.slice(0, MAX_SOURCE_BYTES) };
}

function stripCommentsForScan(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, '');
}

/** Extracts #include/#define lines and top-level typedef/struct/enum/union definitions not already in `snippet`. */
function extractCDefinitions(fullCode: string, snippet: string): string {
  const lines = fullCode.split('\n');
  const directives: string[] = [];
  for (const line of lines) {
    if (/^\s*#\s*(include|define)\b/.test(line) && !snippet.includes(line.trim())) {
      directives.push(line);
    }
  }
  if (!directives.some((d) => /<stdio\.h>/.test(d)) && !/<stdio\.h>/.test(snippet)) {
    directives.unshift('#include <stdio.h>');
  }
  if (!directives.some((d) => /<stdlib\.h>/.test(d)) && !/<stdlib\.h>/.test(snippet)) {
    directives.unshift('#include <stdlib.h>');
  }

  const typeBlocks: string[] = [];
  const defPattern = /\b(?:typedef\s+(?:struct|union|enum)\b|(?:struct|union|enum)\s+[A-Za-z_]\w*\s*\{|typedef\s+[^;{}]+;)/g;
  let match: RegExpExecArray | null;
  let scanFrom = 0;
  while ((match = defPattern.exec(fullCode)) !== null) {
    if (match.index < scanFrom) continue;
    const start = match.index;
    const semiIdx = fullCode.indexOf(';', start);
    const braceIdx = fullCode.indexOf('{', start);
    let end = -1;
    if (braceIdx !== -1 && (semiIdx === -1 || braceIdx < semiIdx)) {
      let depth = 0;
      let i = braceIdx;
      while (i < fullCode.length) {
        if (fullCode[i] === '{') depth += 1;
        else if (fullCode[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            const trailingSemi = fullCode.indexOf(';', i);
            end = trailingSemi !== -1 ? trailingSemi + 1 : i + 1;
            break;
          }
        }
        i += 1;
      }
    } else if (semiIdx !== -1) {
      end = semiIdx + 1;
    }
    if (end > start) {
      const block = fullCode.slice(start, end).trim();
      if (!snippet.includes(block)) typeBlocks.push(block);
      scanFrom = end;
      defPattern.lastIndex = end;
    }
  }

  return [...directives, ...typeBlocks].join('\n');
}

function buildSynthesizedSource(
  definitions: string,
  snippet: string,
  startLine: number,
  endLine: number,
  harness: SynthesizedHarness,
): string {
  const defLine = Math.max(9_000, endLine + 500);
  const driverLine = Math.max(10_000, endLine + 1_000);
  if (harness.mode === 'helper_driver') {
    return [
      `#line ${defLine} "user_code.c"`,
      definitions,
      `#line ${startLine} "user_code.c"`,
      snippet,
      `#line ${driverLine} "user_code.c"`,
      harness.driver,
    ]
      .filter(Boolean)
      .join('\n');
  }
  return [
    `#line ${defLine} "user_code.c"`,
    definitions,
    `#line ${driverLine} "user_code.c"`,
    'int main(void) {',
    harness.preamble,
    `#line ${startLine} "user_code.c"`,
    snippet,
    `#line ${driverLine + 500} "user_code.c"`,
    harness.driver || 'return 0;',
    '}',
  ]
    .filter(Boolean)
    .join('\n');
}

type EngineOutcome =
  | { kind: 'json'; body: Record<string, unknown> }
  | { kind: 'timeout' }
  | { kind: 'error'; body: Record<string, unknown> };

async function runGdbEngine(
  projectRoot: string,
  sourcePath: string,
  stdinPath: string,
  tempDir: string,
): Promise<EngineOutcome> {
  const engineMainPath = path.join(projectRoot, 'engine', 'main.py');
  const hasPythonEngine = fs.existsSync(engineMainPath);
  let stdoutData = '';
  let stderrData = '';

  if (hasPythonEngine) {
    try {
      const pyRes = await execWithTimeout(
        'python',
        [engineMainPath, sourcePath, '--max-steps', '500', '--timeout', '3.0', '--stdin', stdinPath],
        projectRoot,
        TIMEOUT_MS,
      );
      stdoutData = pyRes.stdout;
      stderrData = pyRes.stderr;
    } catch (err: any) {
      if (err?.message === 'TIMEOUT') return { kind: 'timeout' };
      throw err;
    }
  } else {
    const wrapperPath = path.join(projectRoot, 'engine', 'compiler_wrapper.exe');
    const runnerPath = path.join(tempDir, 'runner.exe');
    const buildRes = await execWithTimeout(wrapperPath, ['--build', sourcePath, runnerPath], projectRoot, TIMEOUT_MS);
    stdoutData = buildRes.stdout;
    stderrData = buildRes.stderr;
  }

  const delimitedJson = extractDelimitedJson(stdoutData);
  if (!delimitedJson) {
    try {
      const directJson = JSON.parse(stdoutData.trim());
      if (Array.isArray(directJson)) {
        return { kind: 'json', body: { success: true, trace: directJson, diagnostics: [] } };
      }
      return { kind: 'json', body: directJson };
    } catch {
      return {
        kind: 'error',
        body: {
          success: false,
          error: 'Execution failed to yield structured JSON trace output.',
          rawStderr: stderrData,
        },
      };
    }
  }

  const parsed = JSON.parse(delimitedJson);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (parsed.success === false) {
      return {
        kind: 'json',
        body: {
          success: false,
          error: parsed.error || 'Compilation or runtime failed',
          diagnostics: parsed.diagnostics || [],
        },
      };
    }
    if (parsed.success === true && Array.isArray(parsed.trace)) {
      return {
        kind: 'json',
        body: {
          success: parsed.trace.length > 0,
          trace: parsed.trace,
          diagnostics: parsed.diagnostics || [],
          ...(parsed.trace.length > 0 ? {} : { error: 'Execution produced no trace steps.' }),
        },
      };
    }
  }

  const trace = Array.isArray(parsed) ? parsed : parsed.trace || [];
  return {
    kind: 'json',
    body: {
      success: trace.length > 0,
      trace,
      diagnostics: (!Array.isArray(parsed) && parsed.diagnostics) || [],
    },
  };
}

/** Auto-seed metadata the client shows in the seed banner (see `runSeeded` and `tracer.cli --auto-seed`). */
function seedMeta(payload: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['autoSeeded', 'seedSummary', 'mockStdin', 'harnessCode', 'seed', 'window', 'isolated']) {
    if (payload[key] !== undefined && payload[key] !== null) out[key] = payload[key];
  }
  return out;
}

/** "a; b" of the parts that are present. */
const joinSummaries = (...parts: unknown[]) => parts.filter((part): part is string => typeof part === 'string' && Boolean(part)).join('; ');

type Target = { targetLine?: number; targetFunction?: string; seedInputs?: Record<string, string> };

/** `seedInputs`: the parameter values the learner typed, by name (validated again when the driver is built). */
function readSeeds(raw: unknown): Target['seedInputs'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>)
    .filter(([key, value]) => /^[A-Za-z_]\w{0,63}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof value))
    .map(([key, value]) => [key, String(value).slice(0, 400)]));
}

function readTarget(body: Record<string, unknown>): Target | null {
  const line = typeof body.targetLine === 'number' && Number.isInteger(body.targetLine) && body.targetLine > 0 ? body.targetLine : undefined;
  const fn = typeof body.targetFunction === 'string' && /^[A-Za-z_]\w{0,63}$/.test(body.targetFunction) ? body.targetFunction : undefined;
  if (!line && !fn) return null;
  return { targetLine: line, targetFunction: fn, seedInputs: readSeeds(body.seedInputs) };
}

async function describeFunctions(projectRoot: string, sourcePath: string): Promise<FunctionInfo[] | null> {
  try {
    const out = await execWithTimeout('python', ['-m', 'tracer.cli', sourcePath, '--describe'], projectRoot, TIMEOUT_MS);
    const json = extractDelimitedJson(out.stdout);
    const parsed = json ? JSON.parse(json) : null;
    return parsed?.success && Array.isArray(parsed.functions) ? parsed.functions : null;
  } catch {
    return null;
  }
}

type RunContext = {
  projectRoot: string; tempDir: string; stdinPath: string; fileName: string; stdinEof: boolean;
  code: string; hasMain: boolean; extra: string[];
};

/**
 * Runs one function on its own: a driver main builds the learner's typed inputs for its parameters
 * and calls it. Lines map back to the user's file; the driver's steps are hidden.
 * Throws SeedError for a typed value that cannot be used.
 */
async function runSeeded(ctx: RunContext, fn: FunctionInfo, seeds: Record<string, string>, label: string): Promise<{ payload?: Record<string, any>; error?: string }> {
  const driver = buildSeedDriver(fn, seeds);
  const candidates = buildHarnessCandidates({
    fullCode: ctx.code,
    definitions: extractCDefinitions(ctx.code, ctx.code.split('\n').slice(fn.line - 1, fn.end_line).join('\n')),
    startLine: fn.line,
    endLine: fn.end_line,
    harness: { mode: 'helper_driver', preamble: '', driver },
    hasMain: ctx.hasMain,
  });
  const custom = Object.values(seeds).some((value) => value.trim());
  let lastError: string | undefined;
  for (const candidate of candidates) {
    const candidatePath = path.join(ctx.tempDir, `${label}-${candidate.label}.c`);
    fs.writeFileSync(candidatePath, candidate.source, 'utf-8');
    const payload = await runTracer(ctx.projectRoot, candidatePath, ctx.stdinPath, ctx.fileName, ctx.stdinEof, ctx.extra);
    if (!payload || payload.internal) continue;
    if (!payload.success) { lastError = payload.error; continue; }
    const stored = returnTarget(fn);
    const remapped = remapHarnessPayload(payload, candidate.lineMap, {
      typed: true,
      driverPrefix: 'seed_',
      // `head = push_front(head, 5)`: the caller's pointer takes the result, shown on the closing brace.
      ...(stored ? {
        afterReturn: {
          line: fn.end_line,
          title: `${stored} = ${fn.name}(${fn.params.map((param) => param.name).join(', ')})`,
          detail: `Back in the caller: the pointer ${fn.name}() returned is stored in ${stored}.`,
        },
      } : {}),
    });
    if (!remapped) continue;
    return {
      payload: {
        ...remapped,
        // The parameters are what the learner typed; only sample stdin (scanf) can be auto-seeded.
        autoSeeded: Boolean(payload.autoSeeded),
        seedSummary: joinSummaries(fn.params.length ? describeSeeds(fn, seeds) : '', payload.seedSummary),
        harnessCode: driver,
        seed: { function: fn.name, line: fn.line, params: seedFields(fn), values: seeds },
        isolated: { function: fn.name, seeds: custom ? 'custom' : 'auto' },
      },
    };
  }
  return { error: lastError ?? `Could not run ${fn.name}() on its own.` };
}

/**
 * Run-to-line / isolated function execution.
 * - targetLine in a program that reaches it: the normal trace, with `initialFrameIndex` at its first hit.
 * - targetFunction (or the function around targetLine) that no main reaches: its parameters come
 *   from the AST and a driver main built from the values the learner typed calls it. Nothing is made
 *   up: without `seedInputs` the reply is `status: "needs_seed"` (the seed form), and again, with an
 *   error, for a typed value that cannot be used.
 */
async function runTarget(options: {
  projectRoot: string; tempDir: string; sourcePath: string; stdinPath: string; fileName: string;
  stdinEof: boolean; code: string; hasMain: boolean; target: Target; extra: string[];
}): Promise<Record<string, unknown>> {
  const { projectRoot, tempDir, sourcePath, stdinPath, fileName, stdinEof, code, hasMain, target, extra } = options;
  const shape = (payload: Record<string, any>, more: Record<string, unknown> = {}) => ({
    success: Boolean(payload.success),
    status: 'ok',
    engine: payload.engine,
    trace: payload.trace ?? [],
    frames: payload.frames ?? [],
    diagnostics: payload.diagnostics ?? [],
    ...(payload.error ? { error: payload.error } : {}),
    ...(payload.runtimeError ? { runtimeError: true } : {}),
    ...(payload.needsInput ? { needsInput: true, inputLine: payload.inputLine } : {}),
    ...seedMeta(payload),
    ...more,
  });
  const firstHit = (payload: Record<string, any>, fnName?: string): number => {
    const steps: { line?: number }[] = Array.isArray(payload.trace) ? payload.trace : [];
    const frames: { call_stack?: string[] }[] = Array.isArray(payload.frames) ? payload.frames : [];
    if (target.targetLine) return steps.findIndex((step) => step.line === target.targetLine);
    return fnName ? frames.findIndex((frame) => frame.call_stack?.includes(fnName)) : -1;
  };

  // 1. The program as written, when it has a main: does it get there by itself?
  let whole: Record<string, any> | null = null;
  if (hasMain && !target.seedInputs) {
    whole = await runTracer(projectRoot, sourcePath, stdinPath, fileName, stdinEof, extra);
    if (whole && !whole.internal && !whole.success && Array.isArray(whole.diagnostics) && whole.diagnostics.length) {
      return shape(whole);
    }
    if (whole?.success) {
      const hit = firstHit(whole, target.targetFunction);
      // Still waiting for scanf input before it gets there: the learner types it and goes on.
      if (hit >= 0 || whole.needsInput) return shape(whole, { initialFrameIndex: Math.max(0, hit) });
    }
  }

  // 2. Run one function on its own.
  const functions = await describeFunctions(projectRoot, sourcePath);
  if (!functions) return { success: false, error: 'Could not read the functions of this program (does it compile?).', diagnostics: [] };
  const around = target.targetLine ? enclosingFunction(code, target.targetLine, target.targetLine)?.name : undefined;
  const name = target.targetFunction ?? around;
  const fn = functions.find((item) => item.name === name && item.name !== 'main');
  if (!fn) {
    if (whole?.success) return shape(whole, { initialFrameIndex: 0, error: `Line ${target.targetLine} never runs in this program.` });
    return {
      success: false,
      error: target.targetLine
        ? `Line ${target.targetLine} is not inside a function that can run on its own.`
        : `There is no function named "${name}".`,
      diagnostics: [],
    };
  }
  // Nothing calls it with real data: ask for its inputs before it runs. A function with no input to
  // type (no parameters, or only an output buffer / struct values) runs at once.
  if (!target.seedInputs && needsInputs(fn)) {
    return { success: false, status: 'needs_seed', function: fn.name, line: fn.line, params: seedFields(fn), diagnostics: [] };
  }
  const seeds = target.seedInputs ?? {};
  let outcome: { payload?: Record<string, any>; error?: string };
  try {
    outcome = await runSeeded({ projectRoot, tempDir, stdinPath, fileName, stdinEof, code, hasMain, extra }, fn, seeds, 'target');
  } catch (problem) {
    if (problem instanceof SeedError) {
      return { success: false, status: 'needs_seed', function: fn.name, line: fn.line, params: seedFields(fn), error: problem.message, diagnostics: [] };
    }
    throw problem;
  }
  if (!outcome.payload) return { success: false, error: outcome.error, diagnostics: [] };
  const hit = firstHit(outcome.payload, fn.name);
  return shape(outcome.payload, {
    initialFrameIndex: Math.max(0, hit),
    ...(target.targetLine && hit < 0 ? { error: `${fn.name}() ran, but line ${target.targetLine} did not run with these inputs.` } : {}),
  });
}

/** Runs the clang-instrumented tracer. Null when it is disabled, missing, timed out or unreadable. */
async function runTracer(
  projectRoot: string,
  sourcePath: string,
  stdinPath: string,
  fileName: string,
  stdinEof: boolean,
  extra: string[] = [],
): Promise<Record<string, any> | null> {
  const tracerPath = path.join(projectRoot, 'tracer', 'cli.py');
  if (!fs.existsSync(tracerPath) || process.env.CODECRAFT_ENGINE === 'gdb') return null;
  try {
    const traced = await execWithTimeout(
      'python',
      ['-m', 'tracer.cli', sourcePath, '--stdin', stdinPath, '--max-steps', '500', '--timeout', '3.0', '--name', fileName,
        ...(stdinEof ? ['--stdin-eof'] : []), ...extra],
      projectRoot,
      TIMEOUT_MS,
    );
    const json = extractDelimitedJson(traced.stdout);
    return json ? JSON.parse(json) : null;
  } catch {
    // Timeout or spawn failure: callers fall back to the GDB engine.
    return null;
  }
}

/**
 * Extracts cleanly delimited JSON string between tags
 */
function extractDelimitedJson(output: string): string | null {
  const startIdx = output.indexOf(TRACE_START_TAG);
  if (startIdx === -1) return null;
  const contentStart = startIdx + TRACE_START_TAG.length;

  const endIdx = output.indexOf(TRACE_END_TAG, contentStart);
  if (endIdx === -1) return null;

  return output.slice(contentStart, endIdx).trim();
}

/**
 * Executes a child process with a strict timeout guard
 */
function execWithTimeout(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.killed || (error as any).code === 'ETIMEDOUT') {
            return reject(new Error('TIMEOUT'));
          }
          return resolve({
            stdout: stdout || '',
            stderr: stderr || error.message,
            exitCode: (error as any).code || 1,
          });
        }
        resolve({ stdout: stdout || '', stderr: stderr || '', exitCode: 0 });
      }
    );
  });
}

export async function POST(req: NextRequest) {
  let tempDir: string | null = null;

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body.code !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Invalid payload: "code" must be a string.' },
        { status: 400 }
      );
    }

    const code = body.code;
    const stdin = typeof body.stdin === 'string' ? body.stdin : '';
    // "End input": reads past the end of stdin return EOF instead of pausing for more.
    const stdinEof = body.stdinEof === true;
    const selection = readSelection(body.selection);
    if (stdin.length > MAX_STDIN_BYTES) {
      return NextResponse.json(
        { success: false, error: 'Program input exceeds maximum permitted size (64 KB).' },
        { status: 400 }
      );
    }
    if (code.length > MAX_SOURCE_BYTES) {
      return NextResponse.json(
        { success: false, error: 'Source code exceeds maximum permitted size (128 KB).' },
        { status: 400 }
      );
    }

    // 1. Establish isolated temporary working directory inside engine/.tmp
    const projectRoot = process.cwd();
    const tempBaseDir = path.join(projectRoot, 'engine', '.tmp');
    if (!fs.existsSync(tempBaseDir)) {
      fs.mkdirSync(tempBaseDir, { recursive: true });
    }
    const uniqueId = crypto.randomBytes(8).toString('hex');
    tempDir = fs.mkdtempSync(path.join(tempBaseDir, `run-${uniqueId}-`));
    const sourcePath = path.join(tempDir, 'source.c');
    fs.writeFileSync(sourcePath, code, 'utf-8');
    const stdinPath = path.join(tempDir, 'stdin.txt');
    fs.writeFileSync(stdinPath, stdin, 'utf-8');

    const fileName = typeof body.fileName === 'string' && /^[\w.-]{1,64}$/.test(body.fileName) ? body.fileName : 'program.c';
    const hasMain = /\bmain\s*\(/.test(stripCommentsForScan(code));
    let fastDiagnostics: unknown[] = [];
    let fastError: string | undefined;
    /** The program ran but never reached the selection (main never calls that function). */
    let unreached: Record<string, any> | null = null;
    const reply = (payload: Record<string, any>) => NextResponse.json({
      success: Boolean(payload.success),
      engine: payload.engine,
      trace: payload.trace ?? [],
      frames: payload.frames ?? [],
      diagnostics: payload.diagnostics ?? [],
      ...(payload.error ? { error: payload.error } : {}),
      ...(payload.runtimeError ? { runtimeError: true } : {}),
      ...(payload.needsInput ? { needsInput: true, inputLine: payload.inputLine } : {}),
      ...seedMeta(payload),
      // Visualize Selection: the steps from the first to the last one on the selected lines.
      ...(selection ? { window: selectionWindow(payload.trace, selection) } : {}),
    });
    // Input is never made up: a scanf past what the learner typed pauses every kind of run (plain,
    // selection, run-to-line, one function) with `needsInput`, and the console asks for the value.

    // Run-to-line / run one function on its own.
    const target = readTarget(body);
    if (target) {
      const json = await runTarget({ projectRoot, tempDir, sourcePath, stdinPath, fileName, stdinEof, code, hasMain, target, extra: [] });
      return NextResponse.json(json, { status: 200 });
    }

    // 2. Fast Path: if no selection OR full file has main(), trace normally first.
    if (!selection || hasMain) {
      const payload = await runTracer(projectRoot, sourcePath, stdinPath, fileName, stdinEof, []);
      if (payload && !payload.internal) {
        // Waiting for input: the learner types it and the run goes on toward the selection.
        if (payload.success && selection && !payload.needsInput && !selectionReached(payload.trace, selection)) {
          unreached = payload;
        } else if (payload.success || !selection) {
          return reply(payload);
        } else {
          fastDiagnostics = Array.isArray(payload.diagnostics) ? payload.diagnostics : [];
          fastError = typeof payload.error === 'string' ? payload.error : undefined;
        }
      }

      if (!unreached && !fastDiagnostics.length && !fastError) {
        const gdbOutcome = await runGdbEngine(projectRoot, sourcePath, stdinPath, tempDir);
        if (gdbOutcome.kind === 'timeout') {
          if (!selection) {
            return NextResponse.json(
              {
                success: false,
                error: 'Execution timeout: Program exceeded 3 seconds execution limit (infinite loop protection).',
                diagnostics: [],
              },
              { status: 200 }
            );
          }
        } else if (gdbOutcome.kind === 'json') {
          if (gdbOutcome.body.success || !selection) {
            return NextResponse.json(gdbOutcome.body, { status: 200 });
          }
          fastDiagnostics = Array.isArray(gdbOutcome.body.diagnostics) ? gdbOutcome.body.diagnostics : [];
          fastError = typeof gdbOutcome.body.error === 'string' ? gdbOutcome.body.error : undefined;
        } else if (!selection) {
          return NextResponse.json(gdbOutcome.body, { status: 200 });
        }
      }
    }

    // 3. Fallback Path: full file lacks main() or failed compilation with an active selection.
    if (selection) {
      const codeLines = code.split('\n');
      // Lines inside a function are driven by calling that whole function.
      const owner = enclosingFunction(code, selection.startLine, selection.endLine);
      const drive = owner ?? selection;
      const snippet =
        drive.startLine <= codeLines.length
          ? codeLines.slice(drive.startLine - 1, Math.min(drive.endLine, codeLines.length)).join('\n')
          : selection.selectedText;
      const definitions = extractCDefinitions(code, snippet);
      // A selection inside a function nothing calls with real data: run that function with the values
      // the learner types. Nothing is made up, so there is no fallback to an invented harness either.
      const fn = owner ? (await describeFunctions(projectRoot, sourcePath))?.find((item) => item.name === owner.name) : undefined;
      if (fn) {
        const typed = readSeeds(body.seedInputs);
        const ask = (error?: string) => NextResponse.json({
          success: false, status: 'needs_seed', function: fn.name, line: fn.line, params: seedFields(fn), ...(error ? { error } : {}), diagnostics: [],
        });
        if (!typed && needsInputs(fn)) return ask();
        let seeded: Awaited<ReturnType<typeof runSeeded>>;
        try {
          seeded = await runSeeded({ projectRoot, tempDir, stdinPath, fileName, stdinEof, code, hasMain, extra: [] }, fn, typed ?? {}, 'seeded');
        } catch (problem) {
          if (problem instanceof SeedError) return ask(problem.message);
          throw problem;
        }
        if (!seeded.payload) return NextResponse.json({ success: false, error: seeded.error, diagnostics: fastDiagnostics });
        // Reached, or paused at a scanf before getting there: the console asks and the run goes on.
        if (selectionReached(seeded.payload.trace, selection) || seeded.payload.needsInput) return reply(seeded.payload);
        return reply({
          ...seeded.payload,
          error: `${fn.name}() ran with your inputs, but lines ${selection.startLine}–${selection.endLine} did not run. Try other values (Customize Inputs).`,
        });
      }
      const harness = await synthesizeSelectionHarness({ definitions, snippet, fullCode: code });
      // Preferred: the real tracer on a harness that keeps the user's line numbers (address-keyed
      // frames, so structures draw like any other run).
      if (harness) {
        const candidates = buildHarnessCandidates({
          fullCode: code, definitions, startLine: drive.startLine, endLine: drive.endLine, harness, hasMain,
        });
        for (const candidate of candidates) {
          const candidatePath = path.join(tempDir, `harness-${candidate.label}.c`);
          fs.writeFileSync(candidatePath, candidate.source, 'utf-8');
          const payload = await runTracer(projectRoot, candidatePath, stdinPath, fileName, stdinEof, []);
          if (!payload || payload.internal || !payload.success) continue;
          const remapped = remapHarnessPayload(payload, candidate.lineMap);
          if (!remapped && unreached) return reply(unreached);
          if (!remapped) {
            return NextResponse.json({
              success: false,
              error: 'The selected lines never ran with the sample data the harness built.',
              diagnostics: [],
            }, { status: 200 });
          }
          return NextResponse.json({
            ...remapped,
            synthesized: true,
            autoSeeded: true,
            seedSummary: joinSummaries(harness.mode === 'helper_driver' ? 'a generated main() calls it with sample data' : "the selection's variables get sample values", remapped.seedSummary),
            harnessCode: harness.mode === 'helper_driver' ? harness.driver : `${harness.preamble}\n/* selection */\n${harness.driver}`.trim(),
            window: selectionWindow(remapped.trace, selection),
          }, { status: 200 });
        }
      }
      // The program itself ran fine: show that run (the selection is reported as not reached).
      if (unreached) return reply(unreached);
      // Fallback: the GDB engine on the older #line-mapped harness.
      if (harness) {
        const synthesized = buildSynthesizedSource(definitions, snippet, drive.startLine, drive.endLine, harness);
        const userCodePath = path.join(tempDir, 'user_code.c');
        fs.writeFileSync(userCodePath, synthesized, 'utf-8');
        const harnessOutcome = await runGdbEngine(projectRoot, userCodePath, stdinPath, tempDir);
        if (harnessOutcome.kind === 'timeout') {
          return NextResponse.json(
            {
              success: false,
              error: 'Execution timeout while running synthesized harness.',
              diagnostics: fastDiagnostics,
            },
            { status: 200 }
          );
        }
        if (harnessOutcome.kind === 'json' && harnessOutcome.body.success) {
          return NextResponse.json({ ...harnessOutcome.body, synthesized: true }, { status: 200 });
        }
        return NextResponse.json(
          {
            ...(harnessOutcome.kind === 'json' ? harnessOutcome.body : harnessOutcome.body),
            diagnostics:
              harnessOutcome.kind === 'json' && Array.isArray(harnessOutcome.body.diagnostics) && harnessOutcome.body.diagnostics.length
                ? harnessOutcome.body.diagnostics
                : fastDiagnostics,
          },
          { status: 200 }
        );
      }
    }

    return NextResponse.json(
      {
        success: false,
        error: fastError ?? 'The program did not compile or produce a trace.',
        diagnostics: fastDiagnostics,
      },
      { status: 200 }
    );
  } catch (error: any) {
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Internal server error while executing trace.',
      },
      { status: 500 }
    );
  } finally {
    // 4. Cleanup: Purge temporary files
    if (tempDir && fs.existsSync(tempDir)) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Silent cleanup
      }
    }
  }
}
