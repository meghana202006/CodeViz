'use client';
import { useState, type ReactNode } from 'react';
import type { Step } from '@/lib/types';
import { cn } from '@/lib/utils';

function Value({ value, type, hover, onHover, changed }: { value: string; type: string; hover: string | null; onHover: (v: string | null) => void; changed: boolean }) {
  const isAddr = value.startsWith('0x');
  return (
    <span
      key={value}
      onMouseEnter={isAddr ? () => onHover(value) : undefined}
      onMouseLeave={isAddr ? () => onHover(null) : undefined}
      title={value === '?' ? 'Uninitialized' : type}
      className={cn(
        '-mx-1 rounded px-1',
        changed && 'animate-flash',
        value === '?' && 'italic text-ink-dim',
        value === 'NULL' && 'text-ink-muted',
        isAddr && 'cursor-pointer text-gold underline decoration-gold/40 decoration-dotted underline-offset-2',
        isAddr && hover === value && 'bg-gold/15',
      )}
    >
      {value}
    </span>
  );
}

function Section({ title, meta, children }: { title: string; meta: string; children: ReactNode }) {
  return (
    <section className="flex min-h-0 flex-col">
      <header className="flex items-center justify-between px-3 pb-1.5 pt-2.5">
        <h3 className="text-[12.5px] font-medium text-ink">{title}</h3>
        <span className="font-mono text-[11px] text-ink-dim">{meta}</span>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto px-3 pb-3">{children}</div>
    </section>
  );
}

export function StackHeapView({ step, prev }: { step: Step; prev?: Step }) {
  const [hover, setHover] = useState<string | null>(null);
  const frames = [...step.frames].reverse(); // top of stack first
  const prevVar = (fn: string, name: string) => prev?.frames.find((f) => f.fn === fn)?.vars.find((v) => v.name === name)?.value;
  const prevNode = (addr: string) => prev?.heap.find((h) => h.addr === addr);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-line overflow-auto sm:grid-cols-2 sm:divide-x sm:divide-y-0 sm:overflow-hidden">
      <Section title="Stack" meta={`${frames.length} ${frames.length === 1 ? 'frame' : 'frames'}`}>
        {frames.map((f, fi) => (
          <div key={`${frames.length - fi}:${f.fn}`} className={cn('overflow-hidden rounded-lg border bg-obsidian/60', fi === 0 ? 'border-gold/40' : 'border-line')}>
            <div className="flex items-center justify-between border-b border-line px-2.5 py-1 font-mono text-[12px]">
              <span className="text-ink">{f.fn}()</span>
              {fi === 0 && <span className="text-[10.5px] text-gold">running</span>}
            </div>
            {f.vars.map((v) => (
              <div key={`${v.name}@${v.addr}`} className={cn('flex items-baseline gap-2 px-2.5 py-1 font-mono text-[12.5px]', hover === v.value && 'bg-gold/5')}>
                <span className="text-ink">{v.name}</span>
                <span className="text-[10.5px] text-ink-dim">{v.type}</span>
                <span className="ml-auto"><Value value={v.value} type={v.type} hover={hover} onHover={setHover} changed={prevVar(f.fn, v.name) !== v.value} /></span>
                <span className="w-[58px] text-right text-[10.5px] text-ink-dim">{v.addr}</span>
              </div>
            ))}
          </div>
        ))}
      </Section>

      <Section title="Heap" meta={`${step.heap.length} ${step.heap.length === 1 ? 'block' : 'blocks'}`}>
        {step.heap.length === 0 && <p className="px-1 pt-2 text-[12.5px] leading-5 text-ink-dim">Nothing is allocated yet. Blocks from malloc will appear here.</p>}
        {step.heap.map((h) => {
          const old = prevNode(h.addr);
          // The struct's real fields: data plus its pointer fields (next, or left/right).
          const pointerFields = h.links?.length ? h.links.map((link) => [link.field, link.target] as const) : [['next', h.next] as const];
          const oldLink = (field: string) => (old?.links?.length ? old.links.find((link) => link.field === field)?.target : field === 'next' ? old?.next : undefined);
          const rows = [['data', 'int', h.data, old?.data] as const, ...pointerFields.map(([field, value]) => [field, 'pointer', value, oldLink(field)] as const)];
          return (
            <div key={h.addr} className={cn('overflow-hidden rounded-lg border bg-obsidian/60 transition-colors', hover === h.addr ? 'border-gold' : step.active === h.addr ? 'border-gold/40' : 'border-line')}>
              <div className="flex items-center justify-between border-b border-line px-2.5 py-1 font-mono text-[12px]">
                <span className="text-gold" onMouseEnter={() => setHover(h.addr)} onMouseLeave={() => setHover(null)}>{h.addr}</span>
                <span className={cn('text-[10.5px]', old ? 'text-ink-dim' : 'text-gold')}>{old ? 'Node' : 'new'}</span>
              </div>
              {rows.map(([name, type, value, was]) => (
                <div key={name} className="flex items-baseline gap-2 px-2.5 py-1 font-mono text-[12.5px]">
                  <span className="text-ink">{name}</span>
                  <span className="ml-auto"><Value value={value} type={type} hover={hover} onHover={setHover} changed={was !== value} /></span>
                </div>
              ))}
            </div>
          );
        })}
      </Section>
    </div>
  );
}
