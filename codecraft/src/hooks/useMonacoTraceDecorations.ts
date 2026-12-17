'use client';

import { useEffect, useRef } from 'react';
import type * as Monaco from 'monaco-editor';
import type { Diagnostic, SelectionRange } from '@/lib/types';
import { diagnosticsToMarkers, traceDecorations } from '@/src/utils/editorDiagnostics';

type EditorApi = {
  editor: Monaco.editor.IStandaloneCodeEditor;
  monaco: typeof Monaco;
};

/**
 * Paints execution-line, breakpoint, selection-focus, and compiler markers.
 * Depends on the trace, active selection, and diagnostics, not on each keystroke.
 */
export function useMonacoTraceDecorations(
  api: EditorApi | null,
  stepLine: number,
  hint: string | undefined,
  breakpoints: number[],
  diagnostics: Diagnostic[],
  selectionRange?: SelectionRange | null,
) {
  const collection = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null);
  const owner = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ stepLine, hint, breakpoints, diagnostics, selectionRange });
  latest.current = { stepLine, hint, breakpoints, diagnostics, selectionRange };
  const breakpointKey = breakpoints.join(',');
  const diagnosticKey = diagnostics
    .map((item) => `${item.line}:${item.severity}:${item.token}:${item.message}`)
    .join('|');
  const selectionKey = selectionRange ? `${selectionRange.startLine}:${selectionRange.endLine}` : '';

  useEffect(() => {
    if (!api) return;
    const model = api.editor.getModel();
    if (!model) return;
    const current = latest.current;

    api.monaco.editor.setModelMarkers(
      model,
      'codecraft',
      diagnosticsToMarkers(api.monaco, model, current.diagnostics),
    );

    if (owner.current !== api.editor || !collection.current) {
      owner.current = api.editor;
      collection.current = api.editor.createDecorationsCollection();
    }
    collection.current.set(
      traceDecorations(api.monaco, model, current.stepLine, current.hint, current.breakpoints, current.selectionRange),
    );
  }, [api, stepLine, hint, breakpointKey, diagnosticKey, selectionKey]);

  useEffect(() => {
    if (!api || stepLine < 1) return;
    api.editor.revealLineInCenterIfOutsideViewport(stepLine);
  }, [api, stepLine]);
}
