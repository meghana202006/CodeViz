import { describe, expect, it } from 'vitest';
import {
  debugPositions, firstBreakpointHit, normalizeBreakpoints, positionAt, shownStep, stepOver, toggleBreakpoint, type DebugStep,
} from '@/src/utils/debugger';

const at = (line: number, depth = 1): DebugStep => ({ line, frames: Array.from({ length: depth }, () => ({})) });

// The Push front sample, as the tracer records it: a step is the state after its line ran, a call is
// a step on the callee's first line (9), and line 19 completes once the call is back.
const push = [
  at(16), at(17), at(18),                  // 1-3  main: enter, head = NULL, check i <= 3
  at(9, 2), at(10, 2), at(11, 2), at(12, 2), at(13, 2), // 4-8 push_front
  at(19),                                  // 9    head = push_front(...) completes
  at(18),                                  // 10   check i <= 3
  at(9, 2), at(10, 2), at(11, 2), at(12, 2), at(13, 2), // 11-15
  at(19), at(21),                          // 16-17
];

describe('breakpoint lists', () => {
  it('toggles a line and keeps the list sorted and unique', () => {
    expect(toggleBreakpoint([], 12)).toEqual([12]);
    expect(toggleBreakpoint([12], 5)).toEqual([5, 12]);
    expect(toggleBreakpoint([5, 12], 12)).toEqual([5]);
    expect(normalizeBreakpoints([9, 3, 9, 0, -2, 1.5, 3])).toEqual([3, 9]);
  });
});

describe('debugPositions', () => {
  const positions = debugPositions(push);
  it('puts a call on its call-site line, in the caller, then stops on the function signature', () => {
    expect(positions[3]).toEqual({ line: 19, depth: 1, shown: 3 }); // before the call
    expect(positions[4]).toEqual({ line: 9, depth: 2, shown: 4 });  // signature: parameters set
    expect(positions[5]).toEqual({ line: 10, depth: 2, shown: 4 }); // first body line, same memory
    expect(positions[9]).toEqual({ line: 19, depth: 1, shown: 8 }); // the assignment completing
    expect(positions[0]).toEqual({ line: 16, depth: 1, shown: 1 });
    expect(positions).toHaveLength(push.length + 2);
  });
  it('keeps a call with no completing step on its own line', () => {
    expect(debugPositions([at(5), at(9, 2)])[1]).toEqual({ line: 9, depth: 2, shown: 1 });
  });
});

describe('firstBreakpointHit', () => {
  const positions = debugPositions(push);
  it('stops before the call on a call line, which a post-state step on line 19 would miss', () => {
    expect(firstBreakpointHit(positions, [19])).toBe(4);
  });
  it('stops at the first breakpoint reached, in execution order', () => {
    expect(firstBreakpointHit(positions, [12, 19])).toBe(4);
    expect(firstBreakpointHit(positions, [12])).toBe(8);
    expect(firstBreakpointHit(positions, [9])).toBe(5);
  });
  it('is 0 with no breakpoints or when none of them runs', () => {
    expect(firstBreakpointHit(positions, [])).toBe(0);
    expect(firstBreakpointHit(positions, [40])).toBe(0);
  });
});

describe('stepOver', () => {
  const positions = debugPositions(push);
  it('enters the function on a call line and waits on its signature, with the parameters set', () => {
    expect(positions[stepOver(positions, 4) - 1]).toEqual({ line: 9, depth: 2, shown: 4 });
    expect(stepOver(positions, 4)).toBe(5);
  });
  it('goes line by line inside the function, then back to the caller', () => {
    expect(stepOver(positions, 5)).toBe(6); // signature -> first body line
    expect(stepOver(positions, 6)).toBe(7);
    expect(stepOver(positions, 9)).toBe(10); // return n; -> back at the assignment in main
    expect(stepOver(positions, 10)).toBe(11);
  });
  it('has more stops than steps once calls add signature stops, and walks every one before finishing', () => {
    const lines: number[] = [];
    let at$ = 1;
    while (at$ <= positions.length) { lines.push(positions[at$ - 1].line); at$ = stepOver(positions, at$); }
    expect(positions.length).toBeGreaterThan(push.length);
    expect(lines.slice(-3)).toEqual([13, 19, 21]);
    expect(at$).toBe(positions.length + 1);
  });
  it('is one line on a line with no call', () => {
    expect(stepOver(positions, 1)).toBe(2);
  });
  it('treats a one-line loop as one line', () => {
    const p = debugPositions([at(5), at(6), at(6), at(6), at(7)]);
    expect(stepOver(p, 2)).toBe(5);
  });
  it('finishes past the last position, and stays finished', () => {
    expect(stepOver(positions, positions.length)).toBe(positions.length + 1);
    expect(stepOver(positions, positions.length + 1)).toBe(positions.length + 1);
  });
  it('copes with an empty trace and a position before the start', () => {
    expect(stepOver([], 1)).toBe(1);
    expect(stepOver(positions, 0)).toBe(1);
  });
});

describe('what is on screen while stopped', () => {
  const positions = debugPositions(push);
  const total = push.length;
  it('shows the memory from before the line runs, and the call result on the signature stop', () => {
    expect(shownStep(positions, 4, total)).toBe(3);
    expect(shownStep(positions, 5, total)).toBe(4);
    expect(shownStep(positions, 6, total)).toBe(4);
    expect(shownStep(positions, 1, total)).toBe(1);
    expect(shownStep(positions, positions.length + 1, total)).toBe(total); // finished: the last step
  });
  it('keeps the chosen position, and reads any other step as "next one is about to run"', () => {
    expect(positionAt(positions, 4, 5, total)).toBe(5); // the signature stop
    expect(positionAt(positions, 4, 6, total)).toBe(6);
    expect(positionAt(positions, 1, 1, total)).toBe(1);
    expect(positionAt(positions, 1, 2, total)).toBe(2);
    expect(positionAt(positions, 4, 4, total)).toBe(6); // scrubbed to step 4: the last stop that shows it
  });
});
