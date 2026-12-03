import type { Step } from '@/lib/types';

export type PatchMode = 'keep' | 'future' | 'morph';

export type PatchResult = {
  steps: Step[];
  /** 1-based playback index to show after the patch. */
  index: number;
  mode: PatchMode;
};

/** First and last 1-based source lines that differ. Null when the buffers match. */
export function changedLineSpan(before: string, after: string): { first: number; last: number } | null {
  if (before === after) return null;
  const previous = before.split('\n');
  const next = after.split('\n');
  const limit = Math.max(previous.length, next.length);
  let first = -1;
  let last = -1;
  for (let i = 0; i < limit; i += 1) {
    if ((previous[i] ?? '') !== (next[i] ?? '')) {
      if (first < 0) first = i + 1;
      last = i + 1;
    }
  }
  return first < 0 ? null : { first, last };
}

function stepKey(step: Step): string {
  return JSON.stringify([
    step.line,
    step.title,
    step.active ?? '',
    (step.heap ?? []).map((node) => [
      node.addr,
      node.data,
      node.next,
      node.links?.map((link) => [link.field, link.target]) ?? [],
    ]),
    (step.frames ?? []).map((frame) => [
      frame.fn,
      frame.vars.map((variable) => [variable.name, variable.type, variable.value, variable.addr]),
    ]),
  ]);
}

function sameTrace(previous: Step[], next: Step[]): boolean {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i += 1) {
    if (stepKey(previous[i]) !== stepKey(next[i])) return false;
  }
  return true;
}

/** Stay on the current index when that line still exists; otherwise the nearest step on the same line. */
function landOnPath(steps: Step[], index: number, line: number): number {
  const clamped = Math.min(Math.max(index, 1), steps.length);
  if (steps[clamped - 1]?.line === line) return clamped;
  let best = clamped;
  let bestDist = Infinity;
  for (let i = 0; i < steps.length; i += 1) {
    if (steps[i].line !== line) continue;
    const dist = Math.abs(i + 1 - index);
    if (dist < bestDist) {
      bestDist = dist;
      best = i + 1;
    }
  }
  return bestDist === Infinity ? clamped : best;
}

/**
 * Splice a freshly compiled trace into the timeline the user is already watching.
 * Edits past the current line replace only the unplayed tail.
 * Edits at or before that line retarget the same index on the new path.
 */
export function patchExecution(input: {
  previous: Step[];
  next: Step[];
  index: number;
  before: string;
  after: string;
}): PatchResult {
  const { previous, next, before, after } = input;
  const index = Math.min(Math.max(Math.round(input.index) || 1, 1), Math.max(previous.length, 1));
  if (next.length === 0) return { steps: previous, index, mode: 'keep' };

  const clamped = Math.min(index, next.length);
  if (sameTrace(previous, next)) return { steps: previous, index: clamped, mode: 'keep' };

  const current = previous[index - 1] ?? previous[0];
  const span = changedLineSpan(before, after);
  const editIsAhead = span !== null && current !== undefined && span.first > current.line;
  const aligned = next[index - 1];

  // The edit is still in the future and this index is the same source line.
  // Keep the frame on screen and replace only the unplayed tail, even when
  // earlier snapshots differ by uninitialized bytes.
  if (editIsAhead && aligned && aligned.line === current.line) {
    const steps = [...previous.slice(0, index), ...next.slice(index)];
    if (sameTrace(previous, steps)) return { steps: previous, index, mode: 'keep' };
    return { steps, index, mode: 'future' };
  }

  return {
    steps: next,
    index: landOnPath(next, index, current?.line ?? 1),
    mode: 'morph',
  };
}
