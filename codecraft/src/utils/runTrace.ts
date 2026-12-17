import type { Diagnostic, SelectionRange, Step } from '@/lib/types';
import { parseSteps, TraceShapeError } from '@/src/utils/traceSchema';
import { parseFrames } from '@/lib/trace';
import type { SeedField } from '@/lib/seedDriver';

/** Run-to-line / run one function on its own (see /api/run-trace). */
export type TraceTarget = {
  targetLine?: number;
  targetFunction?: string;
  /**
   * The values the learner typed for the function's parameters, by name. A function that runs on its
   * own never gets made-up values: without these the server asks for them (`needsSeed`).
   */
  seedInputs?: Record<string, string>;
};

/** The function needs the learner to enter its inputs before it can run on its own. */
export type SeedRequest = { function: string; line: number; params: SeedField[]; error?: string };

/** Inputs CodeCraft generated so the run could go ahead (shown in the seed banner). */
export type SeedInfo = {
  /** CodeCraft chose the values (false: the learner typed them). */
  auto: boolean;
  /** `head = [10 -> 20 -> 30]; stdin = 5 3 8`. */
  summary: string;
  /** The generated driver main, for the curious. */
  harnessCode?: string;
  /** Sample stdin given to scanf/fgets/getchar; "Customize Inputs" puts it in the Input pane. */
  mockStdin?: string;
  /** The function that ran on its own, with its parameters; "Customize Inputs" opens the seed form. */
  seed?: SeedRequest & { values?: Record<string, string> };
};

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
  /** Run-to-line: the 0-based step where the target line or function first runs. */
  initialFrameIndex?: number;
  /** The target function ran on its own (driver main with sample data). */
  isolated?: { function: string; seeds: 'auto' | 'custom' };
  /** status "needs_seed": ask the learner for parameter values. */
  needsSeed?: SeedRequest;
  /** Some inputs were generated (no typed stdin, or a function nothing calls). */
  seeded?: SeedInfo;
  /** Visualize Selection: first and last step (0-based) on the selected lines. */
  window?: { start: number; end: number };
};

function readSeeded(body: Record<string, unknown>): SeedInfo | undefined {
  if (typeof body.seedSummary !== 'string' || !body.seedSummary) return undefined;
  const seed = body.seed && typeof body.seed === 'object' ? body.seed as Record<string, unknown> : null;
  return {
    auto: body.autoSeeded === true,
    summary: body.seedSummary,
    ...(typeof body.harnessCode === 'string' ? { harnessCode: body.harnessCode } : {}),
    ...(typeof body.mockStdin === 'string' ? { mockStdin: body.mockStdin } : {}),
    ...(seed && typeof seed.function === 'string' && Array.isArray(seed.params)
      ? {
          seed: {
            function: seed.function,
            line: typeof seed.line === 'number' ? seed.line : 1,
            params: seed.params as SeedField[],
            ...(seed.values && typeof seed.values === 'object' ? { values: seed.values as Record<string, string> } : {}),
          },
        }
      : {}),
  };
}

function readWindow(value: unknown, length: number): RunTraceResult['window'] {
  if (!value || typeof value !== 'object') return undefined;
  const { start, end } = value as { start?: unknown; end?: unknown };
  if (typeof start !== 'number' || typeof end !== 'number' || start < 0 || end < start || end >= length) return undefined;
  return { start, end };
}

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
    suggestion: typeof item.suggestion === 'string' ? item.suggestion : undefined,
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
    status?: unknown; function?: unknown; line?: unknown; params?: unknown; initialFrameIndex?: unknown; isolated?: unknown; window?: unknown;
  };
  if (body.status === 'needs_seed' && typeof body.function === 'string' && Array.isArray(body.params)) {
    return {
      success: false,
      trace: [],
      diagnostics: readDiagnostics(body.diagnostics),
      needsSeed: {
        function: body.function,
        line: typeof body.line === 'number' ? body.line : 1,
        params: body.params as SeedField[],
        ...(typeof body.error === 'string' ? { error: body.error } : {}),
      },
    };
  }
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
    ...(success && typeof body.initialFrameIndex === 'number' && body.initialFrameIndex >= 0
      ? { initialFrameIndex: Math.min(body.initialFrameIndex, trace.length - 1) }
      : {}),
    ...(success && body.isolated && typeof body.isolated === 'object' ? { isolated: body.isolated as RunTraceResult['isolated'] } : {}),
    ...(success && readSeeded(payload as Record<string, unknown>) ? { seeded: readSeeded(payload as Record<string, unknown>) } : {}),
    ...(success && readWindow(body.window, trace.length) ? { window: readWindow(body.window, trace.length) } : {}),
  };
}

function wasAborted(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

export async function requestTrace(
  code: string, signal?: AbortSignal, stdin = '', fileName?: string, stdinEof = false, selection?: SelectionRange,
  target?: TraceTarget,
): Promise<RunTraceResult> {
  try {
    const res = await fetch('/api/run-trace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, stdin, fileName, stdinEof, ...(selection ? { selection } : {}), ...(target ?? {}) }),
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
