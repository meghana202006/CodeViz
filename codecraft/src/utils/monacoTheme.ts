import type * as Monaco from 'monaco-editor';

export const CODECRAFT_THEME = 'codecraft';

/** Matches the existing obsidian / gold editor chrome. */
export function defineCodecraftTheme(monaco: typeof Monaco) {
  monaco.editor.defineTheme(CODECRAFT_THEME, {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: 'c4a7e7' },
      { token: 'keyword.control', foreground: 'c4a7e7' },
      { token: 'string', foreground: 'a6d189' },
      { token: 'comment', foreground: '5f6978', fontStyle: 'italic' },
      { token: 'number', foreground: 'f2a65a' },
      { token: 'type', foreground: '7dcfff' },
      { token: 'identifier', foreground: 'e6e8eb' },
      { token: 'delimiter', foreground: 'e6e8eb' },
    ],
    colors: {
      'editor.background': '#0d0f12',
      'editor.foreground': '#e6e8eb',
      'editorGutter.background': '#0d0f12',
      'editorLineNumber.foreground': '#5f6978',
      'editorLineNumber.activeForeground': '#f59e0b',
      'editorCursor.foreground': '#f59e0b',
      'editor.selectionBackground': '#f59e0b47',
      'editor.inactiveSelectionBackground': '#f59e0b24',
      'editor.lineHighlightBackground': '#00000000',
      'editor.lineHighlightBorder': '#00000000',
      'editorWidget.background': '#1b1f26',
      'editorWidget.border': '#2f3643',
      'editorHoverWidget.background': '#1b1f26',
      'editorHoverWidget.border': '#2f3643',
      'editorHoverWidget.foreground': '#e6e8eb',
      'editorError.foreground': '#f0616d',
      'editorWarning.foreground': '#e8b34a',
      'editorOverviewRuler.border': '#00000000',
      'scrollbarSlider.background': '#2a303b80',
      'scrollbarSlider.hoverBackground': '#3a4252',
      'scrollbarSlider.activeBackground': '#3a4252',
    },
  });
}
