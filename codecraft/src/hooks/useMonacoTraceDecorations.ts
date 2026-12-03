'use client';

import { useEffect, useRef } from 'react';
import type * as Monaco from 'monaco-editor';
import type { Diagnostic } from '@/lib/types';
import { diagnosticsToMarkers, traceDecorations } from '@/src/utils/editorDiagnostics';

type EditorApi = {
  editor: Monaco.editor.IStandaloneCodeEditor;
  monaco: typeof Monaco;
};

/**
 * Paints execution-line, breakpoint, and compiler markers.
 * Depends on the trace and diagnostics, not on each keystroke.
 */
export function useMonacoTraceDecorations(
  api: EditorApi | null,
  stepLine: number,
  hint: string | undefined,
  breakpoints: number[],
  diagnostics: Diagnostic[],
) {
  const collection = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null);
  const owner = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const latest = useRef({ stepLine, hint, breakpoints, diagnostics });
  latest.current = { stepLine, hint, breakpoints, diagnostics };
  const breakpointKey = breakpoints.join(',');
  const diagnosticKey = diagnostics
    .map((item) => `${item.line}:${item.severity}:${item.token}:${item.message}`)
    .join('|');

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
      traceDecorations(api.monaco, model, current.stepLine, current.hint, current.breakpoints),
    );
  }, [api, stepLine, hint, breakpointKey, diagnosticKey]);

  useEffect(() => {
    if (!api || stepLine < 1) return;
    api.editor.revealLineInCenterIfOutsideViewport(stepLine);
  }, [api, stepLine]);
}
