'use client';

/** Program input. Controlled by the workbench so Run Trace can send it to the engine. */
export function StdinPane({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const count = value.split('\n').filter(Boolean).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        aria-label="Program input (stdin)"
        placeholder="Type input for scanf or fgets, one value per line"
        className="min-h-0 flex-1 resize-none bg-obsidian/60 p-3 font-mono text-[12.5px] leading-6 text-ink placeholder:text-ink-dim focus:outline-none"
      />
      <div className="flex h-7 shrink-0 items-center justify-between gap-3 border-t border-line px-3 text-[11.5px] text-ink-dim">
        <span className="truncate">Sent to the program when you run a trace</span>
        <span className="shrink-0 font-mono">{count} {count === 1 ? 'line' : 'lines'}</span>
      </div>
    </div>
  );
}
