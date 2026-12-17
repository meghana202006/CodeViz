'use client';
import { ArrowRight, ChevronRight, CircleAlert, CircleCheck, Lightbulb, Play, Sparkles, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CodeLine } from '@/lib/highlight';
import type { ProblemKind } from '@/lib/problemGuide';
import { cn } from '@/lib/utils';
import { countLabel, type Problem } from '@/src/utils/problems';

type Props = {
  problems: Problem[];
  /** The code in the editor was compiled (false: a sample that was never run, or an edit still being checked). */
  checked: boolean;
  onGoToLine: (line: number) => void;
  /** Show the moment a run-time problem happens on the stage. */
  onShowStep: (step: number) => void;
  onAsk: (question: string) => void;
  /** "It runs, but the result is wrong": what the learner expected. */
  onWrongResult: (expected: string) => void;
};

const KIND: Record<ProblemKind, string> = { syntax: 'Syntax', runtime: 'Runtime', logic: 'Logic' };
const LOOK = {
  error: { icon: CircleAlert, text: 'text-danger', edge: 'border-danger/60' },
  warning: { icon: TriangleAlert, text: 'text-warn', edge: 'border-warn/50' },
  tip: { icon: Lightbulb, text: 'text-stage-wire', edge: 'border-line-strong' },
} as const;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="text-[12px] font-semibold text-ink">{title}</h4>
      <div className="mt-0.5 max-w-[68ch] text-[13px] leading-5 text-ink-muted">{children}</div>
    </div>
  );
}

const action = 'inline-flex items-center gap-1.5 rounded-md border border-line-strong px-2.5 py-1 text-[12px] text-ink transition-colors hover:bg-surface-hover';

function ProblemCard({ problem, open, onToggle, onGoToLine, onShowStep, onAsk }: {
  problem: Problem; open: boolean; onToggle: () => void;
} & Pick<Props, 'onGoToLine' | 'onShowStep' | 'onAsk'>) {
  const look = LOOK[problem.severity];
  const body = `problem-${problem.id.replace(/\W+/g, '-')}`;
  return (
    <li className={cn('overflow-hidden rounded-lg border bg-surface-raised/60', open ? look.edge : 'border-line')}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={body}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover"
      >
        <look.icon className={cn('h-4 w-4 shrink-0', look.text)} aria-label={problem.severity} />
        <span className={cn('min-w-0 flex-1 text-[13px] font-medium text-ink', !open && 'truncate')}>{problem.title}</span>
        <span className="shrink-0 text-[11.5px] text-ink-dim">{problem.severity === 'tip' ? 'Tip' : KIND[problem.kind]}</span>
        <span className="shrink-0 font-mono text-[11.5px] text-ink-muted">Line {problem.line}</span>
        <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-ink-dim transition-transform', open && 'rotate-90')} aria-hidden />
      </button>
      {open && (
        <div id={body} className="space-y-3 border-t border-line px-3 py-3">
          {/* Side by side when the panel is wide enough, so the fix is in view without scrolling. */}
          <div className="flex flex-wrap gap-x-5 gap-y-3">
            <div className="min-w-0 flex-[1_1_240px] space-y-3">
              <Section title="What happened">{problem.happened}</Section>
              <Section title="Why">{problem.why}</Section>
            </div>
            <div className="min-w-0 flex-[1_1_240px]">
              <Section title="How to fix it">
                {problem.fix.length === 1 ? problem.fix[0] : (
                  <ol className="list-decimal space-y-0.5 pl-4">
                    {problem.fix.map((text) => <li key={text}>{text}</li>)}
                  </ol>
                )}
              </Section>
            </div>
          </div>
          {problem.after !== undefined && (
            <div className="overflow-hidden rounded-md border border-line bg-obsidian font-mono text-[12.5px]">
              <div className="flex gap-2 overflow-x-auto border-b border-line px-2.5 py-1.5">
                <span className="w-9 shrink-0 select-none font-sans text-[11.5px] text-danger">Now</span>
                <span className="whitespace-pre"><CodeLine text={problem.before ?? ''} /></span>
              </div>
              <div className="flex gap-2 overflow-x-auto px-2.5 py-1.5">
                <span className="w-9 shrink-0 select-none font-sans text-[11.5px] text-ok">Fixed</span>
                <span className="whitespace-pre"><CodeLine text={problem.after} /></span>
              </div>
            </div>
          )}
          {problem.compiler && (
            <p className="text-[12px] text-ink-dim">
              C compiler said: <span className="break-words font-mono text-[11.5px]">{problem.compiler}</span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={cn(action, 'border-gold/50 bg-gold/10 text-gold hover:bg-gold/20')} onClick={() => onGoToLine(problem.line)}>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />Go to line {problem.line}
            </button>
            {problem.step !== undefined && (
              <button type="button" className={action} onClick={() => onShowStep(problem.step!)}>
                <Play className="h-3.5 w-3.5" aria-hidden />See it happen
              </button>
            )}
            <button
              type="button"
              className={action}
              onClick={() => onAsk(`Line ${problem.line}: ${problem.title}. ${problem.compiler ? `The compiler says: ${problem.compiler}. ` : ''}Explain this simply and help me fix it in my code.`)}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden />Ask the mentor
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Every problem in the learner's code: what happened, why, and how to fix it. */
export function ProblemsPane({ problems, checked, onGoToLine, onShowStep, onAsk, onWrongResult }: Props) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [expected, setExpected] = useState('');
  // The first problem is open by default, and again when the open one has been fixed.
  const first = problems[0]?.id ?? null;
  const gone = openId !== '' && !problems.some((item) => item.id === openId);
  useEffect(() => { if (gone) setOpenId(first); }, [gone, first]);

  const compileErrors = problems.filter((item) => item.severity === 'error' && item.compiler).length;
  const counted = countLabel(problems);
  return (
    <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-3">
      {problems.length > 0 && (
        <p className="text-[12.5px] text-ink-muted">
          {counted ? <span className="font-semibold text-ink">{counted} to look at. </span> : null}
          {compileErrors > 1
            ? 'Start with the first one: one mistake often causes the errors after it.'
            : compileErrors === 1 ? 'The program cannot run until the error is fixed.'
              : counted ? 'The program runs, but these can make it crash or give wrong results.' : 'Nothing is broken. This is a good habit to learn.'}
        </p>
      )}
      <ul className="space-y-1.5">
        {problems.map((problem) => (
          <ProblemCard
            key={problem.id}
            problem={problem}
            open={problem.id === openId}
            onToggle={() => setOpenId(problem.id === openId ? '' : problem.id)}
            onGoToLine={onGoToLine}
            onShowStep={onShowStep}
            onAsk={onAsk}
          />
        ))}
      </ul>

      {problems.length === 0 && (
        <p className="flex items-center gap-2 text-[13px] text-ink-muted">
          {checked && <CircleCheck className="h-4 w-4 shrink-0 text-ok" aria-hidden />}
          {checked ? 'No problems found in the code or in this run.' : 'Press Run Trace to check the code for problems.'}
        </p>
      )}

      {checked && compileErrors === 0 && (
        <form
          className="rounded-lg border border-line px-3 py-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!expected.trim()) return;
            onWrongResult(expected.trim());
            setExpected('');
          }}
        >
          <label htmlFor="expected-result" className="text-[12.5px] text-ink">Is the result still wrong? Tell the mentor what you expected.</label>
          <div className="mt-1.5 flex gap-2">
            <input
              id="expected-result"
              value={expected}
              onChange={(event) => setExpected(event.target.value)}
              placeholder="It should print 15, the sum of 1 to 5"
              className="min-w-0 flex-1 rounded-md border border-line bg-obsidian px-2.5 py-1 text-[12.5px] text-ink placeholder:text-ink-dim"
            />
            <button type="submit" disabled={!expected.trim()} className={cn(action, 'shrink-0 disabled:opacity-50')}>Find the mistake</button>
          </div>
        </form>
      )}
    </div>
  );
}
