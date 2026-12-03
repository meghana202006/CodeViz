import type { ReactNode } from 'react';
import { cn } from './utils';

// Groups: 1 comment, 2 preprocessor, 3 string, 4 keyword, 5 type, 6 constant, 7 number, 8 function call
const CLASSES = ['', 'text-syn-comment italic', 'text-syn-pre', 'text-syn-string', 'text-syn-keyword', 'text-syn-type', 'text-syn-const', 'text-syn-number', 'text-syn-fn'];

type Token = { text: string; cls: string; start: number };

export function tokenize(line: string): Token[] {
  const re = /(\/\/.*$)|(#\s*\w+)|("(?:[^"\\]|\\.)*"|<\w+\.h>)|\b(typedef|struct|return|for|if|else|sizeof)\b|\b(int|void|char|Node)\b|\b(NULL)\b|\b(\d+)\b|\b([A-Za-z_]\w*)(?=\()/g;
  const tokens: Token[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    if (m.index > last) tokens.push({ text: line.slice(last, m.index), cls: '', start: last });
    const group = m.findIndex((g, i) => i > 0 && g !== undefined);
    tokens.push({ text: m[0], cls: CLASSES[group], start: m.index });
    last = m.index + m[0].length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last), cls: '', start: last });
  return tokens;
}

export type Squiggle = { start: number; end: number; severity: 'error' | 'warning'; tip?: ReactNode };

export function CodeLine({ text, squiggle }: { text: string; squiggle?: Squiggle }) {
  const out: ReactNode[] = [];
  tokenize(text).forEach((t, i) => {
    const s = t.start;
    const e = s + t.text.length;
    if (!squiggle || e <= squiggle.start || s >= squiggle.end) {
      out.push(<span key={i} className={t.cls}>{t.text}</span>);
      return;
    }
    const a = Math.max(squiggle.start, s) - s;
    const b = Math.min(squiggle.end, e) - s;
    if (a > 0) out.push(<span key={`${i}a`} className={t.cls}>{t.text.slice(0, a)}</span>);
    out.push(
      <span key={`${i}b`} className={cn(t.cls, 'group relative cursor-help', squiggle.severity === 'error' ? 'squiggle-error' : 'squiggle-warning')}>
        {t.text.slice(a, b)}
        {squiggle.tip}
      </span>,
    );
    if (b < t.text.length) out.push(<span key={`${i}c`} className={t.cls}>{t.text.slice(b)}</span>);
  });
  return <>{out.length ? out : '\u200b'}</>;
}
