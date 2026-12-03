import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFile } from 'child_process';
import crypto from 'crypto';

export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 12000;
const MAX_SOURCE_BYTES = 128 * 1024; // 128 KB limit
const MAX_STDIN_BYTES = 64 * 1024;
const TRACE_START_TAG = '__CODECRAFT_TRACE_START__';
const TRACE_END_TAG = '__CODECRAFT_TRACE_END__';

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

    // 2. Phase 2 tracer: Clang AST instrumentation + runtime snapshots (tracer/).
    //    Falls through to the GDB engine only when the tracer itself fails (`internal`).
    const tracerPath = path.join(projectRoot, 'tracer', 'cli.py');
    if (fs.existsSync(tracerPath) && process.env.CODECRAFT_ENGINE !== 'gdb') {
      const fileName = typeof body.fileName === 'string' && /^[\w.-]{1,64}$/.test(body.fileName) ? body.fileName : 'program.c';
      try {
        const traced = await execWithTimeout(
          'python',
          ['-m', 'tracer.cli', sourcePath, '--stdin', stdinPath, '--max-steps', '500', '--timeout', '3.0', '--name', fileName,
            ...(stdinEof ? ['--stdin-eof'] : [])],
          projectRoot,
          TIMEOUT_MS
        );
        const json = extractDelimitedJson(traced.stdout);
        const payload = json ? JSON.parse(json) : null;
        if (payload && !payload.internal) {
          return NextResponse.json({
            success: Boolean(payload.success),
            engine: payload.engine,
            trace: payload.trace ?? [],
            frames: payload.frames ?? [],
            diagnostics: payload.diagnostics ?? [],
            ...(payload.error ? { error: payload.error } : {}),
            ...(payload.runtimeError ? { runtimeError: true } : {}),
            ...(payload.needsInput ? { needsInput: true, inputLine: payload.inputLine } : {}),
          });
        }
      } catch {
        // Timeout or spawn failure in the tracer: fall back to the GDB engine below.
      }
    }

    // 3. Fallback: GDB-stepping engine (engine/main.py).
    const engineMainPath = path.join(projectRoot, 'engine', 'main.py');
    const hasPythonEngine = fs.existsSync(engineMainPath);

    let stdoutData = '';
    let stderrData = '';

    if (hasPythonEngine) {
      // Execute modular pipeline: compiler.py -> gdb_controller.py -> parser.py with safeguards.py
      try {
        const pyRes = await execWithTimeout(
          'python',
          [engineMainPath, sourcePath, '--max-steps', '500', '--timeout', '3.0', '--stdin', stdinPath],
          projectRoot,
          TIMEOUT_MS
        );
        stdoutData = pyRes.stdout;
        stderrData = pyRes.stderr;
      } catch (err: any) {
        if (err.message === 'TIMEOUT') {
          return NextResponse.json(
            {
              success: false,
              error: 'Execution timeout: Program exceeded 3 seconds execution limit (infinite loop protection).',
              diagnostics: [],
            },
            { status: 200 }
          );
        }
        throw err;
      }
    } else {
      // Fallback to compiled binary wrapper if python script unavailable
      const wrapperPath = path.join(projectRoot, 'engine', 'compiler_wrapper.exe');
      const runnerPath = path.join(tempDir, 'runner.exe');
      const buildRes = await execWithTimeout(
        wrapperPath,
        ['--build', sourcePath, runnerPath],
        projectRoot,
        TIMEOUT_MS
      );
      stdoutData = buildRes.stdout;
      stderrData = buildRes.stderr;
    }

    // 3. Extract and parse Universal JSON Trace from delimited output block
    const delimitedJson = extractDelimitedJson(stdoutData);
    if (!delimitedJson) {
      // Check if raw output is directly JSON
      try {
        const directJson = JSON.parse(stdoutData.trim());
        if (Array.isArray(directJson)) {
          return NextResponse.json({ success: true, trace: directJson, diagnostics: [] });
        }
        return NextResponse.json(directJson, { status: 200 });
      } catch {
        return NextResponse.json(
          {
            success: false,
            error: 'Execution failed to yield structured JSON trace output.',
            rawStderr: stderrData,
          },
          { status: 200 }
        );
      }
    }

    const parsed = JSON.parse(delimitedJson);

    // Diagnostic object, or a successful trace that may include compiler warnings.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (parsed.success === false) {
        return NextResponse.json(
          {
            success: false,
            error: parsed.error || 'Compilation or runtime failed',
            diagnostics: parsed.diagnostics || [],
          },
          { status: 200 }
        );
      }
      if (parsed.success === true && Array.isArray(parsed.trace)) {
        return NextResponse.json({
          success: parsed.trace.length > 0,
          trace: parsed.trace,
          diagnostics: parsed.diagnostics || [],
          ...(parsed.trace.length > 0
            ? {}
            : { error: 'Execution produced no trace steps.' }),
        });
      }
    }

    // If result is the trace array
    const trace = Array.isArray(parsed) ? parsed : (parsed.trace || []);
    return NextResponse.json({
      success: trace.length > 0,
      trace,
      diagnostics: (!Array.isArray(parsed) && parsed.diagnostics) || [],
    });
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
