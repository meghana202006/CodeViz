/**
 * Everything wrong with the learner's program, as one list for the Problems tab and the editor.
 *
 * Nothing here is guessed: compile and logic problems come from GCC, run-time problems from what the
 * tracer saw happen (a bad index, a NULL pointer, a loop that never ended). `lib/problemGuide.ts`
 * turns them into what happened / why / how to fix.
 */
import { codeOf, explainDiagnostic, type Guide, type ProblemKind } from '@/lib/problemGuide';
import type { TraceFrame } from '@/lib/trace';
import type { Diagnostic } from '@/lib/types';

/** error: it must be fixed; warning: it is probably a mistake; tip: good practice, never prompts. */
export type ProblemSeverity = 'error' | 'warning' | 'tip';

export type Problem = {
  id: string;
  kind: ProblemKind;
  severity: ProblemSeverity;
  line: number;
  title: string;
  happened: string;
  why: string;
  fix: string[];
  /** The source line now, and corrected. Only when the correction is known exactly. */
  before?: string;
  after?: string;
  /** The compiler's own words. */
  compiler?: string;
  /** What the editor underlines on the line ('' = all of it). */
  token: string;
  /** 1-based playback step where it happens (run-time problems). */
  step?: number;
};

const RANK: Record<ProblemSeverity, number> = { error: 0, warning: 1, tip: 2 };
const IDENT = /[A-Za-z_]\w*/g;

function compileProblems(diagnostics: Diagnostic[], lines: string[]): Problem[] {
  return diagnostics.map((diagnostic) => {
    const { line = diagnostic.line, after, ...guide } = explainDiagnostic(diagnostic, lines);
    const before = lines[line - 1] ?? '';
    const changed = after !== undefined && after.trim() !== codeOf(before).trim();
    return {
      ...guide,
      id: `c:${line}:${guide.title}`,
      severity: diagnostic.severity,
      line,
      token: line === diagnostic.line ? diagnostic.token : '',
      compiler: diagnostic.message,
      ...(changed ? { before: before.trim(), after: after.trim() } : {}),
    };
  });
}

/* ---------------------------------------------------------------- run time */

type RuntimeGuide = Omit<Guide, 'kind' | 'line' | 'after'> & { severity?: ProblemSeverity };

/** The tracer's one-line finding (`ub_warning`), explained. */
function explainFinding(finding: string, text: string): RuntimeGuide | null {
  const quoted = /'([^']+)'/.exec(finding)?.[1] ?? 'it';
  const index = /^Index (-?\d+) is outside the array '([^']+)' \(valid: (-?\d+) to (-?\d+)\)/.exec(finding);
  if (index) {
    const [, at, name, , last] = index;
    const size = Number(last) + 1;
    const offByOne = Number(at) === size;
    return {
      title: `Index ${at} is outside the array ${name}`,
      happened: `This line used ${name}[${at}], but ${name} has ${size} element${size === 1 ? '' : 's'}: positions 0 to ${last}.`,
      why: offByOne
        ? `Counting starts at 0, so the last position is ${last}, not ${at}. C does not check this: it silently touches the memory next to the array.`
        : 'C does not check array positions. It silently reads or overwrites other memory, which can change other variables or crash later.',
      fix: [
        ...(offByOne ? [`If a loop gives the index, use < instead of <= so it stops at ${last}.`] : ['Check how the index is calculated before this line.']),
        ...(Number(at) < 0 ? ['The index went below 0: stop, or check for empty, before going lower.'] : [`Or give ${name} a bigger size if it really needs more elements.`]),
      ],
    };
  }
  if (finding.startsWith('Following the NULL pointer')) {
    return {
      title: `${quoted} is NULL here`,
      happened: `This line follows the pointer ${quoted}, but it is NULL: it points at nothing.`,
      why: 'There is no struct or value behind NULL, so reading or writing through it stops the program (a segmentation fault). It often happens at the end of a list, in an empty list or tree, or when malloc failed.',
      fix: [`Check it first: if (${quoted} != NULL) { ... }`, 'In a loop, test the pointer in the condition before you use its fields.', 'Or make sure it points at a real node before this line.'],
    };
  }
  if (finding.startsWith('Using freed memory') || finding.startsWith('Reading freed memory')) {
    return {
      title: `${quoted} is used after free`,
      happened: `The memory behind ${quoted} was already given back with free, and this line still uses it.`,
      why: 'After free that memory no longer belongs to you. It may work today and fail tomorrow.',
      fix: ['Move free to after the last use.', 'To walk a list while freeing it, save the next pointer first: next = cur->next; free(cur); cur = next;'],
    };
  }
  if (finding.startsWith('Reading uninitialized')) {
    const heap = finding.includes('heap');
    return {
      title: `${quoted} is used before it has a value`,
      happened: `This line reads ${quoted}, but nothing was stored in it yet, so it holds leftover garbage.`,
      why: heap ? 'malloc gives you memory, but it does not clear it.' : 'C does not set variables to 0 for you.',
      fix: heap
        ? [`Store a value in ${quoted} right after malloc, or use calloc, which fills the memory with 0.`]
        : [`Give it a starting value where you declare it, for example ${/[+*-]=|\+\+|--/.test(text) ? `${quoted} = 0` : `= 0`}.`],
    };
  }
  return null;
}

const ISSUES: Record<string, RuntimeGuide> = {
  double_free: {
    title: 'The same memory is freed twice',
    happened: 'free is called on memory that was already freed.',
    why: 'Two pointers may hold the same address, or the code runs twice. A real system can crash here.',
    fix: ['Free each malloc exactly once.', 'Set the pointer to NULL after free: free(NULL) is harmless.'],
  },
  invalid_free: {
    title: 'free is given something malloc did not create',
    happened: 'The pointer passed to free is not the start of a block from malloc.',
    why: 'Only the exact address that malloc, calloc or realloc returned may be freed. Local variables and arrays are cleaned up on their own.',
    fix: ['Pass the original pointer from malloc, not one that was moved along.', 'Remove the free if this is a normal variable or array.'],
  },
  invalid_realloc: {
    title: 'realloc is given memory that is not valid',
    happened: 'The pointer passed to realloc does not come from malloc, or was already freed.',
    why: 'realloc can only resize a live block.',
    fix: ['Pass the pointer you got from malloc, before any free.'],
  },
};

function crashGuide(signal: string, frame: TraceFrame, text: string): RuntimeGuide {
  if (signal === 'SIGFPE') {
    const divisor = /[/%]\s*\(?\s*([A-Za-z_]\w*)/.exec(codeOf(text))?.[1];
    const depth = frame.call_stack.length - 1;
    const isZero = divisor && frame.stack_vars.some((v) => v.name === divisor && v.value === '0' && (v.frame_depth ?? depth) === depth);
    return {
      title: 'Division by zero',
      happened: isZero ? `This line divides by ${divisor}, and ${divisor} is 0 at this moment.` : 'This line divides a whole number by 0.',
      why: 'Dividing by 0 has no answer, so the program is stopped. The same goes for % (remainder).',
      fix: [`Check first: if (${divisor ?? 'n'} != 0) { ... }`, `Find out why ${divisor ?? 'it'} is 0: step back in the animation to see where it got its value.`],
    };
  }
  if (signal === 'SIGABRT') {
    return {
      title: 'The program stopped itself (abort)',
      happened: 'An assert failed, or the memory manager found damaged memory.',
      why: 'An earlier line probably wrote outside its memory, or a condition you asserted was not true.',
      fix: ['Check the condition in the assert on this line.', 'Look for earlier problems in this list first.'],
    };
  }
  return {
    title: 'The program crashed (segmentation fault)',
    happened: 'This line used memory that does not belong to the program.',
    why: 'Usually a pointer is NULL, was never given an address, or was already freed.',
    fix: ['Look at each pointer on this line in Stack & Heap. Is one NULL or ?', 'Give it a valid address (malloc, or &variable) before this line.', 'For scanf, check that each variable has & in front of it.'],
  };
}

/** The loop a cut-off run was stuck in: its line, and the condition's variables that never changed. */
function stuckLoop(frames: TraceFrame[], lines: string[]): { line: number; step: number; frozen: { name: string; value: string }[] } | null {
  const tail = frames.slice(-Math.min(200, Math.ceil(frames.length / 2)));
  const visits = new Map<number, number>();
  tail.forEach((frame) => { if (frame.event === 'loop') visits.set(frame.line_number, (visits.get(frame.line_number) ?? 0) + 1); });
  // An outer loop is visited less often than the inner one that never ends.
  const line = [...visits].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!line) return null;
  const passes = tail.filter((frame) => frame.event === 'loop' && frame.line_number === line);
  const code = codeOf(lines[line - 1] ?? '');
  const names = new Set(code.match(IDENT) ?? []);
  const valueOf = (frame: TraceFrame, name: string) => {
    const found = frame.stack_vars.filter((v) => v.name === name);
    return found[found.length - 1]?.value;
  };
  const inCondition = [...names].filter((name) => passes.some((frame) => valueOf(frame, name) !== undefined));
  const frozen = inCondition.filter((name) => new Set(passes.map((frame) => valueOf(frame, name))).size === 1);
  return {
    line,
    step: frames.findIndex((frame) => frame.event === 'loop' && frame.line_number === line) + 1,
    // Stuck only when nothing the condition looks at moves (a limit like n standing still is normal).
    frozen: frozen.length === inCondition.length && passes.length > 2
      ? frozen.map((name) => ({ name, value: valueOf(passes[0], name) ?? '' }))
      : [],
  };
}

function runtimeProblems(frames: TraceFrame[], lines: string[]): Problem[] {
  const found: Problem[] = [];
  const add = (frame: TraceFrame, index: number, guide: RuntimeGuide, severity: ProblemSeverity, kind: ProblemKind = 'runtime', line = frame.line_number) => {
    const { severity: own, ...text } = guide;
    const id = `r:${line}:${text.title}`;
    // A loop repeats the same mistake; the first time is the one to look at.
    if (!found.some((item) => item.id === id)) {
      found.push({ ...text, id, kind, severity: own ?? severity, line, token: '', step: index + 1 });
    }
  };

  frames.forEach((frame, index) => {
    const text = lines[frame.line_number - 1] ?? '';
    const tag = frame.checkpoint_tag ?? '';
    const finding = frame.ub_warning ? explainFinding(frame.ub_warning, text) : null;
    if (finding) add(frame, index, finding, 'error');
    else if (tag.startsWith('crash:')) add(frame, index, crashGuide(tag.slice(6), frame, text), 'error');
    const issue = frame.issue && ISSUES[frame.issue.kind];
    if (issue) add(frame, index, issue, 'error', 'runtime', frame.issue?.line || frame.line_number);
  });

  const at = frames.length - 1;
  const last = frames[at];
  if (!last) return found;
  const limit = last.checkpoint_tag?.startsWith('limit:') ? last.checkpoint_tag.slice(6) : null;
  if (limit === 'depth') {
    const fn = last.call_stack[last.call_stack.length - 1] ?? 'The function';
    add(last, at, {
      title: `${fn}() never stops calling itself`,
      happened: `${fn} called itself more than ${last.call_stack.length - 2} times without coming back.`,
      why: 'Each call waits for the next one and takes memory. Without a base case that returns, a real program runs out of stack and crashes.',
      fix: ['Add a base case at the top, for example if (n <= 1) return 1;', 'Check that each call uses a smaller value (n - 1), so it reaches the base case.', 'Check that the base case also catches 0 and negative numbers.'],
    }, 'error', 'logic');
  } else if (limit) {
    const loop = stuckLoop(frames, lines);
    const frozen = loop?.frozen ?? [];
    if (loop && frozen.length) {
      const names = frozen.map((item) => item.name).join(' and ');
      add(last, loop.step - 1, {
        title: 'This loop never ends',
        happened: `The loop on line ${loop.line} kept running: ${frozen.map((item) => `${item.name} stayed ${item.value}`).join(', ')} on every pass.`,
        why: `A loop stops when its condition becomes false. Nothing inside it changes ${names}, so the condition never changes.`,
        fix: [`Change ${frozen.length > 1 ? `one of them (${names})` : names} inside the loop, for example ${frozen[0].name}++ or ${frozen[0].name} = ${frozen[0].name}->next.`, 'Check that this line is inside the { } of the loop.'],
      }, 'error', 'logic', loop.line);
    } else {
      add(last, loop ? loop.step - 1 : at, {
        title: 'The program did not finish',
        happened: `It was stopped ${limit === 'timeout' ? 'after a few seconds' : `after ${frames.length} steps`}${loop ? `, while the loop on line ${loop.line} was still running` : ''}.`,
        why: 'Either a loop never reaches its end (for example it counts in the wrong direction), or the program is correct and simply has a lot to do.',
        fix: ['Play a few passes of the loop and watch whether its variable moves toward the end condition.', 'If the program is meant to be long, try it with smaller numbers.'],
      }, 'warning', 'logic', loop?.line ?? last.line_number);
    }
  }

  // Leaks only count when the program really finished. Good practice, so it never prompts.
  if (last.event === 'return' && last.call_stack.length <= 1 && !limit && !last.checkpoint_tag?.startsWith('crash:')) {
    const leaked = last.nodes.filter((node) => node.region === 'heap' && !node.freed);
    if (leaked.length) {
      const born = frames.findIndex((frame) => frame.nodes.some((node) => node.id === leaked[0].id));
      add(frames[born], born, {
        title: `${leaked.length} block${leaked.length === 1 ? '' : 's'} of memory never freed`,
        happened: `The program ended while ${leaked.length === 1 ? 'a block' : `${leaked.length} blocks`} from malloc ${leaked.length === 1 ? 'was' : 'were'} still in use.`,
        why: 'This is a memory leak. The system cleans up when the program ends, but a program that runs for a long time would slowly eat all the memory.',
        fix: ['Call free once for every malloc, before the program ends.', 'For a list or a tree, write a function that visits every node and frees it.'],
      }, 'tip');
    }
  }
  return found;
}

/** All problems, most important first. Pass no frames when the trace belongs to other code. */
export function collectProblems({ source, diagnostics, frames }: { source: string; diagnostics: Diagnostic[]; frames: TraceFrame[] }): Problem[] {
  const lines = source.split(/\r?\n/);
  const compile = compileProblems(diagnostics, lines);
  const broken = compile.some((item) => item.severity === 'error');
  // A program that does not compile did not run.
  const runtime = broken ? [] : runtimeProblems(frames, lines);
  const seen = new Set<string>();
  return [...compile, ...runtime]
    // "never used" is often only a side effect of the line that does not compile.
    .filter((item) => !broken || !item.title.endsWith('is never used'))
    // What really happened beats the compiler's suspicion about the same line.
    .filter((item) => item.compiler === undefined || item.severity === 'error'
      || !runtime.some((other) => other.line === item.line && (other.title === item.title || overlaps(item, other))))
    .filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)))
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.line - b.line);
}

function overlaps(compile: Problem, runtime: Problem): boolean {
  return ['after free', 'before it has a value', 'Division by zero', 'calls itself forever', 'outside the array']
    .some((words) => compile.title.includes(words) && (runtime.title.includes(words) || (words === 'calls itself forever' && runtime.title.includes('never stops calling'))));
}

/** "2 errors and 1 warning" (tips are not counted). '' when there is nothing to fix. */
export function countLabel(problems: Problem[]): string {
  const count = (severity: ProblemSeverity) => problems.filter((item) => item.severity === severity).length;
  const part = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '');
  return [part(count('error'), 'error'), part(count('warning'), 'warning')].filter(Boolean).join(' and ');
}

/** Editor squiggles for the same problems, so both always agree. */
export function problemMarkers(problems: Problem[]): Diagnostic[] {
  return problems.flatMap((item) => (item.severity === 'tip' ? [] : [{
    line: item.line, token: item.token, severity: item.severity, message: item.title, fix: item.fix[0],
  }]));
}
