import type * as Monaco from 'monaco-editor';
import type { Diagnostic } from '@/lib/types';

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
    const startColumn = index >= 0 ? index + 1 : 1;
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

/** Current execution line, inline hint, and breakpoint dots. */
export function traceDecorations(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  stepLine: number,
  hint: string | undefined,
  breakpoints: number[],
): Monaco.editor.IModelDeltaDecoration[] {
  const lineCount = model.getLineCount();
  const decorations: Monaco.editor.IModelDeltaDecoration[] = [];

  for (const line of breakpoints) {
    if (line < 1 || line > lineCount) continue;
    decorations.push({
      range: new monaco.Range(line, 1, line, 1),
      options: { glyphMarginClassName: 'cc-breakpoint-glyph' },
    });
  }

  if (stepLine >= 1 && stepLine <= lineCount) {
    decorations.push({
      range: new monaco.Range(stepLine, 1, stepLine, 1),
      options: {
        isWholeLine: true,
        className: 'cc-exec-line',
        glyphMarginClassName: 'cc-play-glyph',
        after: hint
          ? { content: `\u00A0\u00A0${hint}`, inlineClassName: 'cc-inline-hint' }
          : undefined,
      },
    });
  }

  return decorations;
}
