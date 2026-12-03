'use client';

import { type OnMount } from '@monaco-editor/react';
import { ChevronRight, CircleAlert, TriangleAlert } from 'lucide-react';
import dynamic from 'next/dynamic';
import { forwardRef, useCallback, useImperativeHandle, useMemo, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { useEditorSource } from '@/src/hooks/useEditorSource';
import { useMonacoTraceDecorations } from '@/src/hooks/useMonacoTraceDecorations';
import { CODECRAFT_THEME, defineCodecraftTheme } from '@/src/utils/monacoTheme';
import type { Diagnostic, Step } from '@/lib/types';
import { cn } from '@/lib/utils';

// The editor bundle is served by this app (app/monaco/vs), not the CDN, so it loads offline too.
const MonacoEditor = dynamic(() => import('@monaco-editor/react').then((mod) => {
  mod.loader.config({ paths: { vs: '/monaco/vs' } });
  return mod.default;
}), { ssr: false });

const NO_BREAKPOINTS: number[] = [];

export type CodeEditorHandle = { getSource: () => string };

type EditorApi = {
  editor: Monaco.editor.IStandaloneCodeEditor;
  monaco: typeof Monaco;
};

type Props = {
  initialSource: string;
  fileName: string;
  step: Step;
  diagnostics: Diagnostic[];
  breakpoints: number[];
  className?: string;
  scope?: string;
  statusMessage?: string | null;
  onUserEdit?: (code: string) => void;
};

export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor(
  { initialSource, fileName, step, diagnostics, breakpoints, className, scope = 'main', statusMessage, onUserEdit },
  ref,
) {
  const { source, onChange, getSource } = useEditorSource(initialSource);
  const [api, setApi] = useState<EditorApi | null>(null);
  const [cursor, setCursor] = useState({ line: step.line || 1, col: 1 });

  useImperativeHandle(ref, () => ({ getSource }), [getSource]);

  const errors = diagnostics.filter((item) => item.severity === 'error').length;
  const warnings = diagnostics.length - errors;
  const lineCount = source.split('\n').length || 1;
  const activeBreakpoints = source === initialSource ? breakpoints : NO_BREAKPOINTS;

  useMonacoTraceDecorations(api, step.line, step.hint, activeBreakpoints, diagnostics);

  const options = useMemo<Monaco.editor.IStandaloneEditorConstructionOptions>(
    () => ({
      readOnly: false,
      domReadOnly: false,
      ariaLabel: 'C source code',
      fontSize: 13,
      lineHeight: 22,
      fontFamily: 'var(--font-mono), ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontLigatures: false,
      tabSize: 4,
      insertSpaces: true,
      detectIndentation: false,
      scrollBeyondLastLine: false,
      automaticLayout: true,
      minimap: { enabled: false },
      glyphMargin: true,
      folding: false,
      lineNumbersMinChars: 3,
      renderLineHighlight: 'none',
      overviewRulerLanes: 0,
      hideCursorInOverviewRuler: true,
      overviewRulerBorder: false,
      padding: { top: 8, bottom: 8 },
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on',
      // The pinned scope header overlapped half-hidden lines at the top of the editor.
      stickyScroll: { enabled: false },
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      parameterHints: { enabled: false },
      wordBasedSuggestions: 'off',
      occurrencesHighlight: 'off',
      selectionHighlight: false,
      renderWhitespace: 'none',
      links: false,
      fixedOverflowWidgets: true,
      scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
    }),
    [],
  );

  const beforeMount = useCallback((monaco: typeof Monaco) => {
    defineCodecraftTheme(monaco);
  }, []);

  const onMount: OnMount = (editor, monaco) => {
    setApi({ editor, monaco });
    const position = editor.getPosition();
    if (position) setCursor({ line: position.lineNumber, col: position.column });
    const subscription = editor.onDidChangeCursorPosition((event) => {
      setCursor({ line: event.position.lineNumber, col: event.position.column });
    });
    editor.onDidDispose(() => subscription.dispose());
  };

  const handleChange = (value: string | undefined) => {
    const next = value ?? '';
    if (next === getSource()) return;
    onChange(next);
    onUserEdit?.(next);
  };

  return (
    <div className={cn('flex min-h-0 flex-col bg-obsidian', className)}>
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line px-3 text-[12px] text-ink-muted">
        <span className="font-mono">{fileName}</span>
        <ChevronRight className="h-3 w-3 text-ink-dim" />
        <span className="font-mono text-ink">{scope}</span>
        <div className="ml-auto flex items-center gap-3 text-[12px]">
          <span className="flex items-center gap-1 text-danger">
            <CircleAlert className="h-3.5 w-3.5" />
            {errors} {errors === 1 ? 'error' : 'errors'}
          </span>
          <span className="flex items-center gap-1 text-warn">
            <TriangleAlert className="h-3.5 w-3.5" />
            {warnings} {warnings === 1 ? 'warning' : 'warnings'}
          </span>
        </div>
      </div>

      {statusMessage && (
        <div role="status" className="flex h-7 shrink-0 items-center gap-1.5 border-b border-danger/30 bg-danger/10 px-3 text-[12px] text-danger">
          <CircleAlert className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{statusMessage}</span>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <MonacoEditor
          height="100%"
          language="c"
          theme={CODECRAFT_THEME}
          value={source}
          onChange={handleChange}
          beforeMount={beforeMount}
          onMount={onMount}
          options={options}
          loading={<div className="h-full w-full bg-obsidian" />}
        />

        <div className="pointer-events-none absolute inset-y-2 right-0 w-2.5" aria-hidden>
          {diagnostics.map((item) => (
            <span
              key={`${item.line}-${item.severity}-${item.token}`}
              className={cn('absolute right-0.5 h-1 w-1.5 rounded-sm', item.severity === 'error' ? 'bg-danger' : 'bg-warn')}
              style={{ top: `${((item.line - 0.5) / lineCount) * 100}%` }}
            />
          ))}
          <span
            className="absolute right-0 h-1 w-2.5 rounded-sm bg-gold transition-[top] duration-200"
            style={{ top: `${((Math.min(step.line, lineCount) - 0.5) / lineCount) * 100}%` }}
          />
        </div>
      </div>

      <div className="flex h-6 shrink-0 items-center gap-4 border-t border-line px-3 font-mono text-[11px] text-ink-dim">
        <span>Ln {cursor.line}, Col {cursor.col}</span>
        <span>Spaces: 4</span>
        <span className="ml-auto">C</span>
        <span>UTF-8</span>
      </div>
    </div>
  );
});

