'use client';

import { type OnMount } from '@monaco-editor/react';
import { ChevronRight, CircleAlert, Sparkles, TriangleAlert, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef, useState, type ReactNode } from 'react';
import type * as Monaco from 'monaco-editor';
import { useEditorSource } from '@/src/hooks/useEditorSource';
import { useMonacoTraceDecorations } from '@/src/hooks/useMonacoTraceDecorations';
import { CODECRAFT_THEME, defineCodecraftTheme } from '@/src/utils/monacoTheme';
import { stripCComments } from '@/src/utils/stepFacts';
import type { Diagnostic, SelectionRange, Step } from '@/lib/types';
import { enclosingFunction } from '@/lib/selectionHarness';
import { cn } from '@/lib/utils';

// The editor bundle is served by this app (app/monaco/vs), not the CDN, so it loads offline too.
const MonacoEditor = dynamic(() => import('@monaco-editor/react').then((mod) => {
  mod.loader.config({ paths: { vs: '/monaco/vs' } });
  return mod.default;
}), { ssr: false });

export type CodeEditorHandle = {
  getSource: () => string;
  /** Puts the cursor on a line, scrolled into view, ready to type. */
  goToLine: (line: number) => void;
};

/** Something is wrong with the code: one line above the editor that leads to the explanations. */
export type ProblemPrompt = { tone: 'error' | 'warning'; count: string; first: string };

type EditorApi = {
  editor: Monaco.editor.IStandaloneCodeEditor;
  monaco: typeof Monaco;
};

type Props = {
  initialSource: string;
  fileName: string;
  step: Step;
  diagnostics: Diagnostic[];
  /** Lines with a breakpoint (red dot). The editor owns where they are; see `onBreakpointsChange`. */
  breakpoints: number[];
  /** A click in the gutter, or an edit that moves or deletes a line, changed the breakpoint lines. */
  onBreakpointsChange?: (lines: number[]) => void;
  /** Debug toolbar (Step Over, Reset), shown under the file bar while a debug run is paused. */
  toolbar?: ReactNode;
  className?: string;
  scope?: string;
  statusMessage?: string | null;
  /** Shown instead of statusMessage when the code has problems the Problems tab explains. */
  problemPrompt?: ProblemPrompt | null;
  onOpenProblems?: () => void;
  activeSelection?: SelectionRange | null;
  onSelectionChange?: (selection: SelectionRange | null) => void;
  onUserEdit?: (code: string) => void;
  /** Run-to-line (`targetLine`) or run one function on its own (`targetFunction`). */
  onRunTarget?: (target: { targetLine?: number; targetFunction?: string }) => void;
};

export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor(
  {
    initialSource,
    fileName,
    step,
    diagnostics,
    breakpoints,
    onBreakpointsChange,
    toolbar,
    className,
    scope = 'main',
    statusMessage,
    problemPrompt,
    onOpenProblems,
    activeSelection = null,
    onSelectionChange,
    onUserEdit,
    onRunTarget,
  },
  ref,
) {
  const { source, onChange, getSource } = useEditorSource(initialSource);
  const [api, setApi] = useState<EditorApi | null>(null);
  const [cursor, setCursor] = useState({ line: step.line || 1, col: 1 });
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onRunTargetRef = useRef(onRunTarget);
  onRunTargetRef.current = onRunTarget;

  // Run reads what the editor shows: the model itself, so no edit can be missed (the buffer ref only
  // learns of a change through onChange).
  useImperativeHandle(ref, () => ({
    getSource: () => api?.editor.getModel()?.getValue() ?? getSource(),
    goToLine: (line) => {
      const model = api?.editor.getModel();
      if (!api || !model) return;
      const at = Math.min(Math.max(1, line), model.getLineCount());
      api.editor.setPosition({ lineNumber: at, column: model.getLineMaxColumn(at) });
      api.editor.revealLineInCenter(at);
      api.editor.focus();
    },
  }), [api, getSource]);

  const errors = diagnostics.filter((item) => item.severity === 'error').length;
  const warnings = diagnostics.length - errors;
  const lineCount = source.split('\n').length || 1;
  const onBreakpointsChangeRef = useRef(onBreakpointsChange);
  onBreakpointsChangeRef.current = onBreakpointsChange;

  useMonacoTraceDecorations(api, step.line, step.hint, breakpoints, diagnostics, activeSelection);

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

    const domNode = document.createElement('div');
    domNode.className = 'z-30 py-0.5';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Visualize Selection';
    button.className =
      'inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-gold/60 bg-surface-raised px-2.5 py-1 font-sans text-[11px] font-medium text-gold shadow-[0_8px_20px_-6px_rgba(0,0,0,0.85)] transition hover:bg-gold/15 disabled:cursor-not-allowed disabled:border-line-strong disabled:text-ink-dim disabled:opacity-60';
    domNode.appendChild(button);

    let pending: { selection: SelectionRange; anchor: Monaco.IPosition; hasCode: boolean } | null = null;
    const widget: Monaco.editor.IContentWidget = {
      getId: () => 'codecraft.visualize-selection',
      getDomNode: () => domNode,
      getPosition: () =>
        pending
          ? {
              position: pending.anchor,
              preference: [
                monaco.editor.ContentWidgetPositionPreference.BELOW,
                monaco.editor.ContentWidgetPositionPreference.ABOVE,
              ],
            }
          : null,
    };

    const handleMouseDown = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const handleClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!pending || !pending.hasCode) return;
      const chosen = pending.selection;
      pending = null;
      editor.layoutContentWidget(widget);
      onSelectionChangeRef.current?.(chosen);
    };
    button.addEventListener('mousedown', handleMouseDown);
    button.addEventListener('click', handleClick);
    editor.addContentWidget(widget);

    // Run-to-line / run a function on its own: right-click menu, keyboard, and a button that
    // appears on a function's signature line while the cursor is on it.
    const functionAt = (line: number) => {
      const code = editor.getModel()?.getValue() ?? '';
      return enclosingFunction(code, line, line);
    };
    const actions = [
      editor.addAction({
        id: 'codecraft.run-to-line',
        label: 'Run to this line',
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 0,
        keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.F10],
        run: (ed) => {
          const line = ed.getPosition()?.lineNumber;
          if (line) onRunTargetRef.current?.({ targetLine: line });
        },
      }),
      editor.addAction({
        id: 'codecraft.run-function',
        label: 'Run this function on its own',
        contextMenuGroupId: 'navigation',
        contextMenuOrder: 0.1,
        precondition: undefined,
        run: (ed) => {
          const line = ed.getPosition()?.lineNumber;
          const fn = line ? functionAt(line) : null;
          if (fn) onRunTargetRef.current?.({ targetFunction: fn.name });
          else if (line) onRunTargetRef.current?.({ targetLine: line });
        },
      }),
    ];

    const runNode = document.createElement('div');
    runNode.className = 'z-30';
    const runButton = document.createElement('button');
    runButton.type = 'button';
    runButton.className =
      'ml-3 inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-ok/50 bg-surface-raised px-2 py-0.5 font-sans text-[11px] font-medium text-ok shadow-[0_8px_20px_-6px_rgba(0,0,0,0.85)] transition hover:bg-ok/15';
    runNode.appendChild(runButton);
    let runAt: { line: number; column: number; name: string } | null = null;
    const runWidget: Monaco.editor.IContentWidget = {
      getId: () => 'codecraft.run-function-widget',
      getDomNode: () => runNode,
      getPosition: () => (runAt ? { position: { lineNumber: runAt.line, column: runAt.column }, preference: [monaco.editor.ContentWidgetPositionPreference.EXACT] } : null),
    };
    const onRunDown = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
    const onRunClick = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (runAt) onRunTargetRef.current?.({ targetFunction: runAt.name });
    };
    runButton.addEventListener('mousedown', onRunDown);
    runButton.addEventListener('click', onRunClick);
    editor.addContentWidget(runWidget);
    // Monaco scrolls with transforms; a native scroll (the browser revealing a clicked widget near
    // the right edge) would only shift the text out of line with the gutter, so undo it.
    const scrollable = editor.getDomNode()?.querySelector<HTMLElement>('.monaco-scrollable-element.editor-scrollable');
    const unscroll = () => { if (scrollable && (scrollable.scrollLeft || scrollable.scrollTop)) { scrollable.scrollLeft = 0; scrollable.scrollTop = 0; } };
    scrollable?.addEventListener('scroll', unscroll);
    const placeRun = (line: number) => {
      const fn = functionAt(line);
      const model = editor.getModel();
      const next = fn && fn.startLine === line && model ? { line, column: model.getLineMaxColumn(line), name: fn.name } : null;
      if (next?.line === runAt?.line && next?.name === runAt?.name) return;
      runAt = next;
      runButton.textContent = next ? `\u25B6 Run ${next.name}()` : '';
      runButton.title = next ? `Run ${next.name}() on its own with inputs you enter (right-click a line for Run to this line)` : '';
      editor.layoutContentWidget(runWidget);
    };

    // Breakpoints: a click on the gutter dot column or the line number toggles one. Monaco tracks each as
    // a decoration over its line, so it moves with the line while code is typed above it, and goes
    // away when the line is deleted or emptied.
    const BREAKPOINT_TRACKING: Monaco.editor.IModelDecorationOptions = {
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    };
    const tracker = editor.createDecorationsCollection();
    const hover = editor.createDecorationsCollection();
    const trackedLines = () => {
      const lines = new Set<number>();
      tracker.getRanges().forEach((range) => { if (!range.isEmpty()) lines.add(range.startLineNumber); });
      return [...lines].sort((a, b) => a - b);
    };
    let reported = '';
    const report = () => {
      // A deleted or emptied line leaves an empty range behind: drop it.
      const live = trackedLines();
      const kept = tracker.getRanges().filter((range) => !range.isEmpty());
      if (kept.length !== tracker.length) tracker.set(kept.map((range) => ({ range, options: BREAKPOINT_TRACKING })));
      const key = live.join(',');
      if (key === reported) return;
      reported = key;
      onBreakpointsChangeRef.current?.(live);
    };
    const toggleBreakpointAt = (line: number) => {
      const model = editor.getModel();
      if (!model || line < 1 || line > model.getLineCount()) return;
      const here = tracker.getRanges().findIndex((range) => !range.isEmpty() && range.startLineNumber === line);
      if (here >= 0) {
        tracker.set(tracker.getRanges().filter((_, index) => index !== here).map((range) => ({ range, options: BREAKPOINT_TRACKING })));
      } else if (model.getLineContent(line).trim()) {
        // Only lines with code can ever be reached.
        tracker.append([{ range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)), options: BREAKPOINT_TRACKING }]);
      }
      report();
    };
    const mouseDown = editor.onMouseDown((event) => {
      const kind = event.target.type;
      const onGutter = kind === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || kind === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS;
      if (!onGutter || !event.event.leftButton || !event.target.position) return;
      toggleBreakpointAt(event.target.position.lineNumber);
      // Monaco also selects the line when its number is clicked: that is not what was meant here.
      if (kind === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS) {
        const at = event.target.position;
        setTimeout(() => editor.setSelection(new monaco.Selection(at.lineNumber, 1, at.lineNumber, 1)), 0);
      }
    });
    // A faint dot under the pointer says where a click will put one.
    const mouseMove = editor.onMouseMove((event) => {
      const kind = event.target.type;
      const onGutter = kind === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || kind === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS;
      const line = onGutter ? event.target.position?.lineNumber : undefined;
      hover.set(line ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'cc-breakpoint-hover' } }] : []);
    });
    const mouseLeave = editor.onMouseLeave(() => hover.clear());
    const contentChange = editor.onDidChangeModelContent(report);

    const posSubscription = editor.onDidChangeCursorPosition((event) => {
      setCursor({ line: event.position.lineNumber, col: event.position.column });
      placeRun(event.position.lineNumber);
    });

    const selSubscription = editor.onDidChangeCursorSelection((event) => {
      const sel = event.selection;
      if (sel.startLineNumber === sel.endLineNumber && sel.startColumn === sel.endColumn) {
        if (pending !== null) {
          pending = null;
          editor.layoutContentWidget(widget);
        }
        return;
      }
      const start = sel.getStartPosition();
      const end = sel.getEndPosition();
      const model = editor.getModel();
      const endLine = end.column === 1 && end.lineNumber > start.lineNumber ? end.lineNumber - 1 : end.lineNumber;
      const startLine = Math.min(start.lineNumber, endLine);
      const normalizedEnd = Math.max(start.lineNumber, endLine);
      const selectedText = model ? model.getValueInRange(sel) : '';
      const hasCode = stripCComments(selectedText).trim().length > 0;

      button.disabled = !hasCode;
      button.title = hasCode ? 'Visualize execution for the highlighted lines' : 'Select executable C code (comments/whitespace only)';

      const anchorCol =
        end.column === 1 && end.lineNumber > start.lineNumber
          ? (model?.getLineMaxColumn(normalizedEnd) ?? 1)
          : end.column;
      pending = {
        selection: { startLine, endLine: normalizedEnd, selectedText },
        anchor: { lineNumber: normalizedEnd, column: anchorCol },
        hasCode,
      };
      editor.layoutContentWidget(widget);
    });

    editor.onDidDispose(() => {
      actions.forEach((action) => action.dispose());
      scrollable?.removeEventListener('scroll', unscroll);
      runButton.removeEventListener('mousedown', onRunDown);
      runButton.removeEventListener('click', onRunClick);
      editor.removeContentWidget(runWidget);
      posSubscription.dispose();
      selSubscription.dispose();
      mouseDown.dispose();
      mouseMove.dispose();
      mouseLeave.dispose();
      contentChange.dispose();
      button.removeEventListener('mousedown', handleMouseDown);
      button.removeEventListener('click', handleClick);
      editor.removeContentWidget(widget);
    });
  };

  const handleChange = (value: string | undefined) => {
    const next = value ?? '';
    if (next === getSource()) return;
    onChange(next);
    onUserEdit?.(next);
  };

  return (
    <div className={cn('flex min-h-0 flex-col bg-obsidian', className)}>
      <div className="flex h-8 shrink-0 items-center gap-1.5 overflow-hidden whitespace-nowrap border-b border-line px-3 text-[12px] text-ink-muted">
        <span className="font-mono">{fileName}</span>
        <ChevronRight className="h-3 w-3 text-ink-dim" />
        <span className="min-w-0 truncate font-mono text-ink">{scope}</span>
        {activeSelection && (
          <button
            type="button"
            onClick={() => onSelectionChange?.(null)}
            aria-label="Clear selection focus"
            title="Exit selection focus and return to full trace"
            className="ml-2 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-gold/40 bg-gold/10 px-2 py-0.5 font-mono text-[11px] text-gold transition hover:bg-gold/20"
          >
            <Sparkles className="h-3 w-3" />
            <span>
              L{activeSelection.startLine}
              {activeSelection.endLine !== activeSelection.startLine ? `–${activeSelection.endLine}` : ''}
            </span>
            <span className="text-gold/80">· Clear</span>
            <X className="h-3 w-3" />
          </button>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-3 text-[12px]">
          <button type="button" onClick={onOpenProblems} title="Show the problems and how to fix them" className="flex items-center gap-3 rounded hover:underline">
            <span className={cn('flex items-center gap-1', errors ? 'text-danger' : 'text-ink-muted')}>
              <CircleAlert className="h-3.5 w-3.5" />
              {errors} {errors === 1 ? 'error' : 'errors'}
            </span>
            <span className={cn('flex items-center gap-1', warnings ? 'text-warn' : 'text-ink-muted')}>
              <TriangleAlert className="h-3.5 w-3.5" />
              {warnings} {warnings === 1 ? 'warning' : 'warnings'}
            </span>
          </button>
        </div>
      </div>

      {toolbar}

      {problemPrompt ? (
        <div
          role="status"
          className={cn(
            'flex min-h-8 shrink-0 items-center gap-2 border-b px-3 py-1 text-[12.5px]',
            problemPrompt.tone === 'error' ? 'border-danger/40 bg-danger/15' : 'border-warn/40 bg-warn/10',
          )}
        >
          {problemPrompt.tone === 'error'
            ? <CircleAlert className="h-4 w-4 shrink-0 text-danger" aria-hidden />
            : <TriangleAlert className="h-4 w-4 shrink-0 text-warn" aria-hidden />}
          <span className={cn('shrink-0 font-semibold', problemPrompt.tone === 'error' ? 'text-danger' : 'text-warn')}>{problemPrompt.count}</span>
          <span className="min-w-0 flex-1 truncate text-ink" title={problemPrompt.first}>{problemPrompt.first}</span>
          <button type="button" onClick={onOpenProblems} className="shrink-0 rounded-md bg-gold px-2 py-0.5 font-medium text-obsidian transition-colors hover:bg-gold-soft">
            How to fix
          </button>
        </div>
      ) : statusMessage && (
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

