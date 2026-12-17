/**
 * Breakpoint and step-over logic for the trace player. Pure functions of the recorded trace, so the
 * same breakpoints always stop at the same places.
 *
 * A trace step is the memory *after* a line ran, and a call shows up as a step on the callee's first
 * line. An IDE stops *before* a line runs, so the debugger works on "positions": a position is
 * "line L is about to run", shown with the memory of the step before it (`DebugPosition.shown`).
 * A call is positioned on its call-site line, in the caller, so a breakpoint on `head = push(head)`
 * stops before the call, and Step Over then enters the function.
 */

/** The part of a step the debugger reads: its source line and how deep the call stack is. */
export type DebugStep = { line: number; frames: readonly unknown[] };

/** Where the run stands when it is stopped before running something. */
export type DebugPosition = {
  line: number;
  depth: number;
  /** The step whose memory is on screen while stopped here (1-based). */
  shown: number;
};

/** A sorted, de-duplicated list of positive whole line numbers. */
export function normalizeBreakpoints(lines: readonly number[]): number[] {
  return [...new Set(lines.filter((line) => Number.isInteger(line) && line >= 1))].sort((a, b) => a - b);
}

/** Toggles one line; the result stays sorted. */
export function toggleBreakpoint(lines: readonly number[], line: number): number[] {
  return lines.includes(line) ? lines.filter((item) => item !== line) : normalizeBreakpoints([...lines, line]);
}

/**
 * The stops of a run, in order. Each step has one: the position before it runs, shown with the
 * memory of the step before. A step that enters a function takes the line and depth of the statement
 * in the caller that made the call (the step that completes it once the call is back), and is
 * followed by one more stop on the function's own first line (its signature), showing the memory
 * right after the call: the parameters are set, nothing in the body has run.
 */
export function debugPositions(steps: readonly DebugStep[]): DebugPosition[] {
  const out: DebugPosition[] = [];
  steps.forEach((step, index) => {
    const depth = step.frames.length;
    const shown = Math.max(1, index);
    const enters = depth > (index > 0 ? steps[index - 1].frames.length : 0);
    if (enters) {
      for (let k = index + 1; k < steps.length; k += 1) {
        if (steps[k].frames.length < depth) {
          out.push({ line: steps[k].line, depth: steps[k].frames.length, shown });
          out.push({ line: step.line, depth, shown: index + 1 });
          return;
        }
      }
    }
    out.push({ line: step.line, depth, shown });
  });
  return out;
}

/**
 * Where a run stops first: the first position, in execution order, on a breakpoint line (what an IDE
 * does). With code that runs top to bottom, that is the topmost breakpoint. 0 when none is reached.
 */
export function firstBreakpointHit(positions: readonly DebugPosition[], breakpoints: readonly number[]): number {
  if (!breakpoints.length) return 0;
  const lines = new Set(breakpoints);
  const index = positions.findIndex((position) => lines.has(position.line));
  return index < 0 ? 0 : index + 1;
}

/**
 * Step Over from position `at`: the very next position that is not this line again. On a line that
 * calls a function that is the function's signature line, where the run waits with the parameters
 * set; from there each click moves one line, and after the last one it is back on the caller's line.
 * Past the last position (`positions.length + 1`) the program is finished.
 */
export function stepOver(positions: readonly DebugPosition[], at: number): number {
  const end = positions.length + 1;
  if (at < 1 || at >= end) return Math.min(Math.max(at, positions.length ? 1 : end), end);
  const here = positions[at - 1];
  for (let index = at; index < positions.length; index += 1) {
    if (positions[index].line !== here.line || positions[index].depth !== here.depth) return index + 1;
  }
  return end;
}

/** The step whose memory is on screen while stopped at position `at` (the last step once finished). */
export function shownStep(positions: readonly DebugPosition[], at: number, total: number): number {
  if (at > positions.length) return Math.max(1, total);
  return positions[Math.max(1, at) - 1]?.shown ?? 1;
}

/**
 * The position the run is at, from the step on screen. `chosen` is the position Step Over or the
 * first stop set: it is kept while its step is shown (two stops can share a step), and any other step
 * the learner scrubs to counts as "about to run the next one", the last stop that shows it.
 */
export function positionAt(positions: readonly DebugPosition[], step: number, chosen: number, total: number): number {
  if (step === shownStep(positions, chosen, total)) return chosen;
  for (let at = positions.length + 1; at >= 1; at -= 1) {
    if (shownStep(positions, at, total) === step) return at;
  }
  return step + 1;
}
