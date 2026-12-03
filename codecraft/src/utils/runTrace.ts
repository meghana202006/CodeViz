import type { Diagnostic, Step } from '@/lib/types';
import { parseSteps, TraceShapeError } from '@/src/utils/traceSchema';
import { parseFrames } from '@/lib/trace';

export type RunTraceResult = {
  success: boolean;
  trace: Step[];
  diagnostics: Diagnostic[];
  error?: string;
  /** True when a newer edit aborted this request. Callers should ignore the payload. */
  aborted?: boolean;
  /** The program stopped at a scanf/getchar/fgets that needs input nobody has typed yet. */
  needsInput?: boolean;
  inputLine?: number;
};

function isDiagnostic(value: unknown): value is Diagnostic {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Diagnostic>;
  return (
    typeof item.line === 'number' &&
    typeof item.message === 'string' &&
    (item.severity === 'error' || item.severity === 'warning')
  );
}

export function readDiagnostics(value: unknown): Diagnostic[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDiagnostic).map((item) => ({
    line: item.line,
    token: typeof item.token === 'string' ? item.token : '',
    severity: item.severity,
    message: item.message,
    fix: typeof item.fix === 'string' ? item.fix : undefined,
  }));
}

/** Normalizes whatever /api/run-trace returned into a shape the workbench can render. */
export function parseRunTracePayload(payload: unknown, httpOk: boolean): RunTraceResult {
  if (!payload || typeof payload !== 'object') {
    return {
      success: false,
      trace: [],
      diagnostics: [],
      error: httpOk ? 'The trace service returned an empty response.' : 'The trace service rejected the request.',
    };
  }

  const body = payload as {
    success?: unknown; trace?: unknown; frames?: unknown; diagnostics?: unknown; error?: unknown;
    needsInput?: unknown; inputLine?: unknown;
  };
  const diagnostics = readDiagnostics(body.diagnostics);
  let trace: Step[] = [];
  let shapeError: string | undefined;
  if (Array.isArray(body.trace)) {
    try {
      trace = parseSteps(body.trace);
      // Keep the tracer's canonical frame on each step so timeline patches carry it along.
      const frames = parseFrames(body.frames);
      if (frames && frames.length === trace.length) trace = trace.map((step, i) => ({ ...step, frame: frames[i] }));
    } catch (problem) {
      if (!(problem instanceof TraceShapeError)) throw problem;
      shapeError = `The engine returned a trace this app cannot read (${problem.message}).`;
    }
  }
  const error = shapeError ?? (typeof body.error === 'string' && body.error.trim() ? body.error : undefined);
  const success = body.success === true && trace.length > 0 && !shapeError;

  if (!httpOk && !error) {
    return { success: false, trace: [], diagnostics, error: 'The trace service rejected the request.' };
  }

  return {
    success,
    trace: success ? trace : [],
    diagnostics,
    // A successful trace can still carry a runtime problem (crash, step limit) to show as a notice.
    error,
    ...(success && body.needsInput === true
      ? { needsInput: true, inputLine: typeof body.inputLine === 'number' ? body.inputLine : undefined }
      : {}),
  };
}

function wasAborted(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

export async function requestTrace(
  code: string, signal?: AbortSignal, stdin = '', fileName?: string, stdinEof = false,
): Promise<RunTraceResult> {
  try {
    const res = await fetch('/api/run-trace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, stdin, fileName, stdinEof }),
      signal,
    });
    const payload = await res.json().catch(() => null);
    if (signal?.aborted) return { success: false, trace: [], diagnostics: [], aborted: true };
    return parseRunTracePayload(payload, res.ok);
  } catch (error) {
    if (wasAborted(error, signal)) {
      return { success: false, trace: [], diagnostics: [], aborted: true };
    }
    return {
      success: false,
      trace: [],
      diagnostics: [],
      error: 'Could not reach the trace service.',
    };
  }
}
