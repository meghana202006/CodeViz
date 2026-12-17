import type * as Monaco from 'monaco-editor';
import type { Diagnostic, SelectionRange } from '@/lib/types';

function clampLine(line: number, lineCount: number) {
  if (!Number.isFinite(line) || line < 1) return 1;
  return Math.min(Math.floor(line), Math.max(1, lineCount));
}

/** Maps backend diagnostics onto Monaco markers so the token is underlined. */
export function diagnosticsToMarkers(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  diagnostics: Diagnostic[],
): Monaco.editor.IMarkerData[] {
  const lineCount = model.getLineCount();
  return diagnostics.map((diagnostic) => {
    const line = clampLine(diagnostic.line, lineCount);
    const text = model.getLineContent(line);
    const token = diagnostic.token ?? '';
    const index = token ? text.indexOf(token) : -1;
    const startColumn = index >= 0 ? index + 1 : Math.max(1, text.search(/\S/) + 1);
    const endColumn = index >= 0 ? startColumn + token.length : model.getLineMaxColumn(line);
    const message = diagnostic.fix ? `${diagnostic.message}\nQuick fix: ${diagnostic.fix}` : diagnostic.message;
    return {
      severity: diagnostic.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
      message,
      startLineNumber: line,
      startColumn,
      endLineNumber: line,
      endColumn: Math.max(startColumn, endColumn),
    };
  });
}

/** Current execution line, inline hint, breakpoint dots, and optional selection focus range. */
export function traceDecorations(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  stepLine: number,
  hint: string | undefined,
  breakpoints: number[],
  selectionRange?: SelectionRange | null,
): Monaco.editor.IModelDeltaDecoration[] {
  const lineCount = model.getLineCount();
  const decorations: Monaco.editor.IModelDeltaDecoration[] = [];

  if (selectionRange) {
    const focusStart = clampLine(Math.min(selectionRange.startLine, selectionRange.endLine), lineCount);
    const focusEnd = clampLine(Math.max(selectionRange.startLine, selectionRange.endLine), lineCount);

    if (focusStart > 1) {
      decorations.push({
        range: new monaco.Range(1, 1, focusStart - 1, model.getLineMaxColumn(focusStart - 1)),
        options: { isWholeLine: true, inlineClassName: 'cc-dim-line' },
      });
    }
    if (focusEnd < lineCount) {
      decorations.push({
        range: new monaco.Range(focusEnd + 1, 1, lineCount, model.getLineMaxColumn(lineCount)),
        options: { isWholeLine: true, inlineClassName: 'cc-dim-line' },
      });
    }
    decorations.push({
      range: new monaco.Range(focusStart, 1, focusEnd, model.getLineMaxColumn(focusEnd)),
      options: {
        isWholeLine: true,
        className: 'cc-focus-line',
        linesDecorationsClassName: 'cc-focus-gutter',
      },
    });
  }

  for (const line of breakpoints) {
    if (line < 1 || line > lineCount) continue;
    decorations.push({
      range: new monaco.Range(line, 1, line, 1),
      options: { isWholeLine: true, className: 'cc-breakpoint-line', glyphMarginClassName: 'cc-breakpoint-glyph' },
    });
  }

  if (stepLine >= 1 && stepLine <= lineCount) {
    decorations.push({
      range: new monaco.Range(stepLine, 1, stepLine, 1),
      options: {
        isWholeLine: true,
        className: 'cc-exec-line',
        // The red dot stays visible when the run is stopped on a breakpoint line.
        glyphMarginClassName: breakpoints.includes(stepLine) ? undefined : 'cc-play-glyph',
        after: hint
          ? { content: `\u00A0\u00A0${hint}`, inlineClassName: 'cc-inline-hint' }
          : undefined,
      },
    });
  }

  return decorations;
}
