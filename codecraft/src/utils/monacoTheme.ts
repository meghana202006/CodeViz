import type * as Monaco from 'monaco-editor';

export const CODECRAFT_THEME = 'codecraft';

/** Matches the navy / gold palette in tailwind.config.ts. */
export function defineCodecraftTheme(monaco: typeof Monaco) {
  monaco.editor.defineTheme(CODECRAFT_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: 'c4a7e7' },
      { token: 'keyword.control', foreground: 'c4a7e7' },
      { token: 'string', foreground: 'a6d189' },
      { token: 'comment', foreground: '8e9cbd', fontStyle: 'italic' },
      { token: 'number', foreground: 'f2a65a' },
      { token: 'type', foreground: '7dcfff' },
      { token: 'identifier', foreground: 'f8fafc' },
      { token: 'delimiter', foreground: 'f8fafc' },
    ],
    colors: {
      'editor.background': '#0b1530',
      'editor.foreground': '#f8fafc',
      'editorGutter.background': '#0b1530',
      'editorLineNumber.foreground': '#8e9cbd',
      'editorLineNumber.activeForeground': '#f59e0b',
      'editorCursor.foreground': '#f59e0b',
      'editor.selectionBackground': '#f59e0b47',
      'editor.inactiveSelectionBackground': '#f59e0b24',
      'editor.lineHighlightBackground': '#00000000',
      'editor.lineHighlightBorder': '#00000000',
      'editorWidget.background': '#182850',
      'editorWidget.border': '#42598f',
      'editorHoverWidget.background': '#182850',
      'editorHoverWidget.border': '#42598f',
      'editorHoverWidget.foreground': '#f8fafc',
      'editorError.foreground': '#f0616d',
      'editorWarning.foreground': '#e8b34a',
      'editorOverviewRuler.border': '#00000000',
      'scrollbarSlider.background': '#33487880',
      'scrollbarSlider.hoverBackground': '#42598f',
      'scrollbarSlider.activeBackground': '#42598f',
    },
  });
}
