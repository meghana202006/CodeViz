# CodeCraft UI shell

Static, mock-data UI for the C visualizer. No backend, compiler or runner.

    npm install
    npm run dev

## Structure
- `app/` layout, global styles, page
- `components/layout/` Navbar, PlaybackBar, TabbedDrawer (collapsible tabbed panel)
- `components/editor/` CodeEditor (Monaco-style mock: execution line, squiggles, inline values)
- `components/terminal/` Console, Input (stdin), AI Mentor panes
- `components/visualization/` React Flow canvas and custom nodes
- `components/inspector/` Stack & Heap view, AI Step Explainer
- `components/workbench/Workbench.tsx` owns all local state and wires everything together
- `hooks/` usePlayback, useMentorChat
- `lib/mock-data.ts` the 20-step trace (same `Step` shape a real tracer can emit), `lib/graph.ts` step to nodes/edges

## Shortcuts
Cmd/Ctrl+Enter runs a trace, Left/Right steps, Space plays or pauses.

## Next steps
- Replace `CodeEditor` internals with `@monaco-editor/react`, using deltaDecorations for the current line and setModelMarkers for diagnostics.
- Replace `STEPS` with the tracer's output. `buildListGraph` already derives the graph from a `Step`.
- Swap fixed 65/35 and 60/40 splits for `react-resizable-panels` if you want drag handles.
