# CodeCraft — DSA Visualizer & AI Voice Tutor

Students write C, the tracer records address-keyed memory snapshots, a universal SVG renderer
auto-lays-out and animates the heap/stack structures, and an AI tutor explains, pauses, and asks Socratic questions.

## Working rules (non-negotiable)

1. **Phased execution.** One phase at a time (roadmap below). At the end of a phase: stop,
   summarize the changes, run the checks, and wait for an explicit "Proceed to Phase X".
2. **Audit before editing.** Read the files you will touch and their callers first.
3. **Never rewrite wholesale.** Small, isolated, reviewable changes. Preserve working features.
4. **No workarounds.** Fix root causes. No `any` in new code, and no `@ts-ignore`.
5. **This app is Next.js 14.2 (App Router), React 18, Tailwind 3.** Do not use Next 15/16
   or React 19 APIs.

## Checks (must pass before a phase is reported done)

```
npm run typecheck        # tsc --noEmit
npm test                 # vitest: renderer layout + detection (src/**/*.test.ts)
npm run test:tracer      # python unittest: Clang tracer end-to-end
npx next build
```
ESLint is not configured yet (`next lint` only prompts). Add a config before relying on it.
Run the dev server with `npx next dev -p 3100` and verify UI changes in a browser at
1440×860, 1280×720 and a narrow width.

## Current state (audited 2026-11-28)

| Area | Location | Notes |
|---|---|---|
| Page shell | `app/` (layout, page, globals.css) | Next 14 App Router |
| Workbench (all state) | `components/workbench/Workbench.tsx` | Owns steps, playback, drawers, run |
| UI components | `components/{layout,editor,terminal,visualization,inspector,ui}` | Radix primitives + Tailwind |
| Renderer (layouts), editor hooks, trace utils | `src/{renderer,hooks,utils}` | Imported as `@/src/...` |
| Samples (20, grouped in the picker) | `lib/presets.ts` (`PRESET_LIST`, `loadPreset`) | Curated: `lib/traces/*.json` with hand-written steps. Generated: `lib/samples/<id>.c` → `python -m tracer.build_samples` → `public/samples/<id>.json` (the `/api/run-trace` payload, fetched on pick). Re-run the script after editing a sample or the tracer; `src/renderer/__tests__/samples.test.ts` checks each is detected as its structure |
| Offline mentor content | `lib/mock-data.ts` | Topic replies; otherwise answers from the current step |
| API | `app/api/run-trace/route.ts` | Spawns `python -m tracer.cli` (GDB `engine/main.py` as fallback) |
| Engine | `engine/*.py` (gcc → gdb → parser), `engine/*.c` (C wrapper/tracer) | Python 3.14, GCC 15.2, GDB 17.1 (MSYS2) |

- `@/*` maps to the project root. `src/` is **not** a Next source dir (routes live in root `app/`).
- Tailwind `content` scans `app/`, `components/`, `hooks/`, `lib/`, `src/`.
- There is no git repository. ESLint is not installed. Tests: vitest (renderer) + unittest (tracer).

### Trace contract (`lib/types.ts` → `Step`)
`{ line, title, detail, frames[{fn, vars[{name,type,value,addr}]}], heap[{addr, data, next, links?[{field,target}]}],
out[], err?, active?, hint?, arrays?[{name, addr, values[], cursors[{name,index}]}] }`.
Heap nodes and array cells are keyed by address. `parseSteps()` validates both bundled JSON and
`/api/run-trace` payloads. Real tracer steps carry their canonical frame on `step.frame` (`lib/trace.ts`);
hand-written samples are converted with `stepToFrame()` (`src/utils/stepFrames.ts`), so the renderer only
ever reads `TraceFrame`s.

### Universal renderer (Phase 3): `src/renderer/` + `components/visualization/UniversalStage.tsx`
- `scene.ts` splits each frame into connected structures and classifies each one (order matters):
  1. One array block:
     - `matrix` when every element is a `{…}` row (`int adj[5][5]`). Its `adj.[i]` row nodes are hidden.
     - `stack` once a `top`/`sp` cursor has pointed into it.
     - `queue` once a `front`/`rear` cursor has.
     - Otherwise `array`.

     These hints are sticky for the whole trace.
  2. `forest`: one array whose other nodes all have `left`/`right` (a Huffman min-heap of tree pointers). Decided
     by field names, so leaves and merged trees look the same. Checked before `buckets`.
  3. `buckets`: one array whose cells start chains (adjacency list / hash table).
  4. `tree`: every node has left/right fields, whatever the current shape (degenerate, two roots or a
     brief x↔y cycle mid-rotation), so AVL rotations never flip to a graph.
  5. `dlist`: every node has prev/next (even half linked), or every edge has an inverse.
  6. `list`: in/out degree ≤ 1. It becomes `stack` (drawn upright) when a `top`/`stack`/`sp` pointer
     holds it, or any of its nodes was ever in a linked stack.
  7. `tree`: single root, acyclic.
  8. `graph`: anything else.
- Layouts:
  - chain order for lists (prev arrows dip under the row); linked stacks stand vertically, top first
  - Reingold–Tilford contours for trees (a lone binary child keeps its side); a forest mid-rotation is
    drawn side by side and a node reached twice is drawn once
  - Tree nodes are circles (58 px): the key inside, extra scalars (`h2`) as a corner badge, sockets on
    the rim
  - Array stacks (`style: 'stack'`):
    - Drawn upright and open at the top, with `[0]` on the floor.
    - Cells above `top` are dashed and keep their stale value.
    - Pushed cells drop in and popped cells lift off.
    - The `top` pin slides along, with a `push 30` / `pop 30` caption (`box.top`, `box.action`).
  - Matrices are a grid with row and column headers; non-zero cells are tinted.
  - Index cursors are colored pills (`roleColor`: top gold, front green, rear red, i sky, j violet).
  - chains hanging under widened array columns for buckets
  - deterministic Fruchterman–Reingold (warm-started from the previous frame, then rectangle
    de-overlap) for graphs
  - structures packed left to right by first appearance
- `buildScenes()` folds over the whole trace, so a step's picture never depends on the path taken.
  Freed blocks keep their last position, so dangling arrows (red, dashed) have a target.
- `UniversalStage`:
  - every node has spring motion values keyed by address (stiffness 300, damping 28)
  - arrows are recomputed from live positions; a retargeted pointer morphs along an arc from its
    old target to its new one (this is what animates AVL rotations)
  - role badges for pointer variables, and a NULL strip for NULL pointers
  - **light-yellow highlight** (`point` token, `#fde68a`) on whatever is pointed at right now: a node
    a pointer variable holds (tree circle, struct card, list node in `ListStage`), a cell it points
    into (`&a[2]`), a cell an index cursor (`i`, `j`, `mid`, ...) sits on, and the stack's top cell.
    Gold stays for "changed this step" and for newly created nodes.
  - checkpoint banner: `avl_imbalance` puts a red ring on the node; `crash:*`
  - structure labels showing what auto-detection chose
  - wheel zoom, drag pan, and a Fit button
- Stage look (all stages; overrides any dimming or fading described elsewhere in this file):
  - colors are the `stage.*` Tailwind tokens (navy board, lighter blue cards, light-blue resting arrows). The rest of the
    app uses the same navy family (`obsidian` = `stage.board`; the Monaco theme repeats the hex values), so change them together.
    IBM Plex Sans is the UI font everywhere; `.cc-stage` also uses it for values. Addresses are light blue (`stage.wire`). Gold = changed this step, `point` = pointed at,
    violet = back-pointers, grey = old or stale;
  - **nothing fades**: blocks stay fully opaque (no ghosting, no `dimmed` opacity) and enter/leave by scale or slide. `dimmed` is
    still computed on frames, and only the Stack & Heap panel uses it.
- View toggle: **Auto** (detect per structure), **Graph** (force-directed for everything) or **Calls**
  (function-call tree). In Auto, traces that are only heap linked lists (`isPureListTrace`) use the
  three-beat `ListStage`.
- Array cells (`CellsBody` in `UniversalStage`): index cursors are pins that slide between cells (stacked
  when they share one); a changed value rolls in; a value copied from another cell of the same array
  (`arr[j] = arr[j + 1]`) flies over in gold. Queues dim cells outside `front..rear` (wrapping for circular
  queues) and caption `enqueue x` / `dequeue x`. Heap arrays reached through a struct field are labelled
  `q->arr`.
- A struct that owns a hinted stack/queue buffer (`q->arr`) does not merge with it into a graph: the edge is
  ignored for structure detection (still drawn), so the buffer keeps its stack/queue layout.
- Arrays of trees (Phase E2, Auto view only; the Graph view stays raw):
  - a struct whose only pointer is to one plain heap array (`mh->array`) is its header: drawn right above the
    array, in the same structure (`withHeader`);
  - `forest` layout: the array on top, its trees side by side beneath in slot order (`layoutForest`, roots = slot
    targets no tree node points to, each laid out by `layoutTree`);
  - an array slot pointing at a tree node is a reference, not structure, when the node has a tree parent or an
    older array already holds it (`referenceEdges`): the arrow is drawn, the structures stay apart
    (`Node *leaves[n]` beside the heap, a `path[]` into a tree);
  - binary nodes are circles in force-directed graphs too, so a node keeps one shape everywhere.
- Live counts and folding (Phase E1):
  - an array with `used` (from the tracer) is live in `[0, used)`. Pointers in the cells past it are stale: they
    do not join structures, and they are drawn faint and dotted;
  - a trailing run of 3+ unused cells (past `used`, never written `?`, or in a `char` array the zero bytes after
    the string, terminator kept in view) is one `+N` chip (`Box.fold`, `foldStart` in `geometry.ts`). Clicking it
    unfolds the array (`buildScenes(frames, view, { expanded })`, state in `Workbench`), and a `fold` button folds
    it back;
  - stacks and queues fold only the cells above the highest index the whole trace reaches (by a cursor or by
    holding a non-zero value): `staticFold` in `buildScenes`, the same at every step, so a stack never changes
    height. Upright stacks draw the chip as their top row (`stackRows`); an unfolded one gets `Box.refold`;
  - never folded: matrices, cells an index cursor is on, and a plain-array fold that would vanish on the next
    step (`int a[6] = {...}` right after its declaration).
- Visualize Selection: `projectTraceToSelection` (`stepFrames.ts`) keeps frames on the selected lines,
  groups passes, and dims by identifiers (innermost frame + globals only). Code without `main()` goes through
  `/api/run-trace`'s harness path: `lib/selectionHarness.ts` builds candidates (in place first, then minimal),
  runs each on the tracer, and remaps lines back (`remapHarnessPayload`, glue steps dropped). The GDB engine is
  only the last fallback. A file with `main` whose run never reaches the selection (`selectionReached`) takes
  the same path (`renamed-main` candidate: `#define main __cc_user_main` + driver). A selection inside a function
  drives the whole function (`enclosingFunction`). The client re-runs whenever the current trace misses the
  selection.
  - Playback window: the whole run is kept (memory before the selection is the starting canvas) and
    `usePlayback(..., { window })` clamps every control to the first..last step on the selected lines
    (`pb.min`/`pb.max`; the bar counts inside the window). Steps between passes are dimmed like the selection
    (`selectionDimmer`) and the pill says "Between passes". "Full run" in the pill lifts the clamp. The route also
    returns `window {start, end}` (`selectionWindow`; `tracer.cli --select-lines S:E` does the same).
  - stdin: **nothing is made up for scanf either.** No run passes `--auto-seed` any more (`tracer/trace/mock_input.py`
    is kept but unused by the route): a read past the stdin pauses with `needsInput` in selection, run-to-line and
    `▶ Run fn()` runs too. `Workbench` remembers how the trace on screen was made (`lastRun`: program + selection +
    seeds, or a `TraceTarget`), and `submitInput`/`endInput` re-run that same way (`resumeRun`), so typing a value
    never drops the selection or asks for the parameters again. **Function parameters are never made up:** a selection
    inside a function nothing calls (found by `describe`) answers `needs_seed` until the learner types its inputs,
    then runs through `runSeeded`; when those inputs do not reach the selected lines it says so, with no fallback to
    the Gemini/heuristic harness (that is only for code `describe` cannot read). Replies carry
    `autoSeeded`, `seedSummary` (`describeSeeds`: `head = [10 -> 20 -> 30]; stdin = 5 3`), `harnessCode`, `mockStdin`
    and `seed` (function + params). `SeedBanner` shows them on the stage; "Customize Inputs" opens `SeedPopover`
    prefilled (re-runs the selection with `seedInputs`) and/or puts `mockStdin` in the Input tab.
- Run-to-line / isolated function (`/api/run-trace` with `{targetLine?, targetFunction?, seedInputs?}`):
  - editor actions "Run to this line" (Ctrl/Cmd+F10) and "Run this function on its own", plus a `▶ Run fn()`
    widget on signature lines (`CodeEditor`); `Workbench.runTarget` jumps playback to `initialFrameIndex`;
  - a line the program reaches opens at its first hit. A function main never calls (or no main) is described by
    `python -m tracer.cli --describe` (`tracer/trace/params.py`) and **asks first**: `needs_seed` (no error) opens
    `SeedPopover` before anything runs, for `▶ Run fn()`, "Run this function on its own", run-to-line and Visualize
    Selection alike. Fields start empty (no `auto` values, no "Auto-Seed" button); `seedFields` marks each typeable
    input `required` (`needsInputs`), and the run button waits for them. Not required: an output buffer (a
    non-const `out`/`result`/`dest`/`buf`, or `postfix`/`prefix`/`infix` after another string; `sampleString`
    decides, starts empty, max(16, 2 × longest input + 1) chars via `stringBuffer`), a `derived` length right after
    an array or string (empty = that one's size), and struct values / other pointers (`isTypeable`: always 0 / NULL).
    A function with nothing to type runs at once. `buildSeedDriver` throws `SeedError` ("Enter a value for ...")
    for an empty required input, so nothing is made up even if the form is bypassed; `seedInputs: 'auto'` is gone.
    `lib/seedDriver.ts` builds the wrapper main (lists built from the tail, BST inserts for trees, `&x` for `T **`)
    and the harness path runs it with glue steps hidden. A function that returns the type of a list/tree it takes by
    value (`returnTarget`) is called as a caller would (`seed_head = push_front(seed_head, seed_value)`), and the first
    step back in main is kept on the function's closing line ("head = push_front(head, value)", `afterReturn` in
    `remapHarnessPayload`). Driver variables in main are shown without `seed_` (`driverPrefix`). The heuristic harness in `lib/ai/gemini.ts` (only for code
    `describe` cannot read) still invents sample values via `sampleString`;
  - typed values (`listItems`, `checkedItems`, `unquote`): lists may be `1, 2, 3`, `1 2 3`, `[1, 2, 3]`, `{1, 2, 3}` or
    `10 -> 20 -> 30`; strings may be JSON-quoted (`"a+b"`, with escapes); chars `'x'` / `'\n'`; bools true/false/1/0.
    An unclosed bracket, a nested list, a non-number item or a bad escape is a `SeedError` shown in the form.
    Control characters are written as C escapes (`cString`, `charLiteral`), so the driver is always plain text.
- Uninitialized state: every stack var / field carries `init_state` (`initialized` | `uninitialized` | `freed`);
  uninitialized values stay `"?"` (the UI relies on it; the spec's `null` is not used). `instrument.py` wraps loads
  of locals, `p->f` and `a[i]` in `__cc_read`, which sets a non-fatal `ub_warning` on the frame ("Reading
  uninitialized variable 'x'", "...heap memory", "Reading freed memory"). UI: dashed `?` chip (`UninitChip`), a
  green `animate-init` glow on the first write, an amber "Undefined behaviour" badge with "Why is this dangerous?"
  (asks the mentor; offline topics in `lib/mock-data.ts`).
- Stage areas (Phase E3, Auto view only; `planAreas` in `scene.ts`, planned once over the whole trace):
  - `input` strip on top: stack/global plain-value arrays, alone in their structure, never changed once full
    (`freq[]`, `keys[]`), each at a fixed x;
  - `main` under the strip: the structure holding the oldest live block, plus other long-lived structures;
  - `tray` under the lowest point main has reached so far (`Scene.tray`): heap pieces cut off from the main
    structure that belong to it at some other step (a node `extractMin` took out, a new node not linked yet);
  - main and tray pieces get a slot for their whole life (`allocateSlots`, keyed by their oldest block, widest
    width they ever reach, bands past `ROW_LIMIT`), so one growing or leaving never slides another;
  - with areas the stage only grows (no zooming in and out). A trace with neither inputs beside something nor
    detached pieces keeps the plain packing (`packRows`);
  - guarded by `stability.test.ts`: no unchanged structure slides as a whole, the stage never shrinks, tray below
    main below strip, in every fixture, sample and preset.

### Recursion tree (`src/renderer/callTree.ts` + `components/visualization/RecursionStage.tsx`)
- `buildCallTree(frames)` folds `call_stack` over the trace into one node per call: fn, args (pointer args
  read as the pointed-at node's key, `→50`), call order, start/end frame, `return_value`. Laid out once (tidy
  tree, parent centred over children), so nodes never move while scrubbing. `callStatusAt` gives
  hidden / active / waiting / returning / done per step.
- Stage: running call gold with a pulse, the path from `main` to it (= the call stack) gold, waiting calls
  light yellow, returned calls green with an `= value` badge; the return value flies up the edge into the
  caller. A call-stack rail on the left pushes/pops plates. Camera fits the calls so far; below 55 % it
  follows the running call instead. Zoom, pan, Fit as in `UniversalStage`.
- `Workbench`: **Calls** view = full tree; **Auto** + recursion with no memory structures (fib, factorial,
  Hanoi) = full tree on the stage. Auto + recursion + structures (recursive BST insert, DFS): the structure
  keeps the whole stage and recursion lives in `RecursionDock` under it:
  - closed (default, 40 px bar): `Recursion · depth N` plus the live call stack as a breadcrumb
    (`main › … › insert(→30, 30)`); crumbs slide in on call, drop on return, the returning call shows `↩ value`;
    the running call never truncates, older ones shrink first;
  - open: a resizable sheet (`codecraft.dock.calls`, open state `codecraft.dock.calls.open`) with the tree.
    The bar stays as its header, so `RecursionStage compact` is only the tree + zoom (no rail, stats, caption).
- Samples: Recursion group (`factorial`, `fibonacci`, `hanoi` in `lib/samples/`). Trees group also has `huffman`
  (min-heap of tree pointers: header, folded cells, forest).

### Debugger: breakpoints, Step Over, Reset (`src/utils/debugger.ts`, `components/editor/DebugBar.tsx`)
- Breakpoints: click the gutter (red-dot column or line number) to toggle; blank lines are refused. `CodeEditor` keeps
  each as a tracked Monaco decoration, so it follows its line while code is edited and goes away with the line, and
  reports the lines up (`onBreakpointsChange` → `Workbench.breakpoints`). The red dot, the faint red line and the hover
  dot are `cc-breakpoint-*` in `globals.css` / `traceDecorations`. Loading a sample clears them.
- A **Run with breakpoints** (no selection) does not play: it stops before the first breakpoint reached in execution
  order (`firstBreakpointHit`) and shows `DebugBar` (Step Over `F10`, Reset). No breakpoint reached: it plays as
  usual and the bar says so.
- **A stop is before a line runs.** A trace step is the memory *after* a line, and a call is a step on the callee's
  first line, so `debugPositions` re-reads the trace: a position (`{line, depth, shown}`) = "line L is about to run", shown with
  step `shown` (`shownStep(positions, at, total)`; a call adds a second stop on the signature that shows the call's step), and a call is positioned on its call-site line in the caller. `Workbench.debug = {stop, at}`;
  `positionAt` keeps `at` while its step is shown and reads any other step (scrubbing) as "next one is about to run".
- `stepOver` (F10, the only step button): the very next position that is not the same line and depth. On a line that
  calls a function it enters it and waits on the function's signature line (its own stop, with the parameters set and
  nothing of the body run), then one line per click; from there each click is one line, and after the last
  line it is back on the caller's line. Past the last position the program is finished. An edit, a sample, a
  selection or a function run ends the debug run. After a scanf resume a debug run stays paused where it was.
- Each click is one `pb.setStep(shownStep(at))` jump (no autoplay between lines).
- **Focus:** while stopped, the frame on screen goes through `focusOnLine(frame, lineText)` (`stepFrames.ts`, the Visualize
  Selection dimmer on the stop's source line): only variables the line names (innermost frame + globals) and what they
  point at one hop away stay bright; everything else is `dimmed` (25 % on the stage, 30 % rows in `StackHeapView`'s
  `dimmed` prop). Only the frame at the current step is dimmed (`stageFrames` in `Workbench`); playback and selections
  are unchanged.
- Not built yet: Resume (run to the next breakpoint), Step Out, conditions. Playback (Play) ignores breakpoints.

### Problems tab: what is wrong, why, how to fix (`src/utils/problems.ts`, `lib/problemGuide.ts`)
- **Facts come from tools, never from the AI:** GCC diagnostics (syntax, linker, suspicious logic) and what the tracer saw
  (`ub_warning`, `issue`, `checkpoint_tag` `crash:*` / `limit:steps|depth|timeout`). `collectProblems({source, diagnostics, frames})`
  makes one list; the tab (`components/terminal/ProblemsPane.tsx`), the strip above the editor, the tab badge and the
  squiggles (`problemMarkers`) all read it, so they always agree.
- `lib/problemGuide.ts` = ordered `RULES` (GCC wording -> title / happened / why / fix / corrected line). To teach a new
  compiler message, add a rule (specific before general) and a test in `problems.test.ts`. Unknown messages still show.
- Severity: `error` (a Run opens the tab), `warning` (strip and badge), `tip` (memory leaks; listed only, never prompts). Live
  re-checks while typing never switch tabs. Run-time findings count only while `tracedCode === buffer`.
- Engine side: `__cc_bounds` (array index) and `__cc_deref` (NULL / freed pointer) calls from `instrument.py`, non-fatal;
  `&a[n]` is allowed. A crash frame carries the finding that caused it. `engine/compiler.py` applies GCC fix-its into
  `Diagnostic.suggestion` and asks clang for linker errors (this GCC hides ld's messages).
- Logic that depends on intent: "Is the result still wrong?" sends the expected result and the real output to Alex.

### Linked-list stage (`components/visualization/ListStage.tsx`, model in `src/utils/listModel.ts`)
Auto mode uses this stage when every step holds only heap linked lists (`isPureListTrace`).
- Nodes have a data chamber and a next-pointer socket with an origin dot. Arrows are SVG cubics
  recomputed from live node motion values every frame.
- **Three beats** on a forward step that rewires `next`: 1 highlight (pulse the socket, ghost
  uninvolved nodes to 40%), 2 retarget (arrowhead arcs from old to new target, then a ripple),
  3 settle (row FLIPs into its new layout; freed nodes scale out). Timings live in `BEATS` and
  divide by playback speed. Autoplay waits through them via `pb.setHold`. Backward steps and
  jumps glide directly. Reduced motion skips the beats.
- Routing: adjacent hops are straight, skip-forward arcs go **over** the row, backward arcs go
  **under** it, and floating-to-row arcs are vertical cubics. NULL is drawn inside the socket.
- Layout is folded over the whole trace (`buildListFrames`), so scrubbing is deterministic. Slot
  order persists; the row snaps to list order only when the head chain reaches every live node. A new node
  whose first `next` is the front node (push front, `frontBound`) floats in front of the row from its malloc,
  and its link is captioned "n->next = head: [5] now points to the front node [10]", not as a reversal. The
  first step's caption is its own title (nothing to diff against).
- All springs use `stiffness: 300, damping: 28`. Role badge colors: head gold, curr sky, prev
  violet, temp/n green, next orange.
- Captions come from `captionFor()` (bypass / reverse / NULL / link / free / malloc / role move).

### Phase 2 tracer (`tracer/`): the default engine
`POST /api/run-trace` runs `python -m tracer.cli` first. It falls back to the GDB engine only
when the tracer reports `internal: true`, or when `CODECRAFT_ENGINE=gdb` is set.
1. `engine/compiler.py` (gcc) produces diagnostics. On compile errors it returns them, as before.
2. `trace/ast_reader.py` reads `clang -Xclang -ast-dump=json` and replays clang's
   "file only when changed" location encoding.
3. `trace/instrument.py` makes inline, newline-free insertions at AST byte offsets. `__LINE__` is
   preserved via `#line 1`.
   - `__CC_FN` goes in every function and `__CC_SCOPE` in every block; both use cleanup
     attributes, so frames and scopes pop on any exit.
   - `__cc_step` goes before statements and inside if/while/for/do conditions and for
     increments.
   - `__cc_local` follows each declaration.
   - malloc/calloc/realloc/free are macros routed to the tracking allocator.
4. `trace/ctypes_table.py` turns qualTypes into a C descriptor table built with `sizeof` and
   `offsetof`.
5. `trace/runtime/cc_runtime.c` writes one JSON line per step. Addresses are virtual and
   deterministic: heap from 0x8000 in allocation order, frames from 0x7ffd0000, globals from
   0x4000.
   - Freed blocks are kept, so dangling pointers stay visible and nothing is reused.
   - Fresh malloc memory is filled with 0xBE, so untouched fields show `?`.
   - Crashes (SIGSEGV/SIGFPE/SIGABRT) become a `fault` frame tagged `crash:<signal>`.
   - Double and invalid frees become `issue` entries; the call itself is ignored.
   - Return values: `return e;` in a non-void function is instrumented as `return __CC_RET(e);`
     (`__auto_type` + `_Generic` picks how to format it); the frame's `return` snapshot carries `"ret"`,
     which the serializer emits as `return_value` and in the annotation ("fact returns 2").
   - A heap array held by a struct field (`q->arr`) gets the struct's `front`/`rear`/`top` ints as cursors.
   - An array that is the only array its struct owns (`mh->array`, `bag.items`) gets `used` from the struct's
     `size`/`count`/`n`/`len`/`length`/`used` field. Owners with `front`/`rear`/`top` get none (a queue's live
     range is `front..rear`).
6. `trace/serialize.py` builds the canonical frames:
   `{step, line_number, event, stack_vars[{frame, frame_depth, name, type, address, value}],
   nodes[{id, type, region, freed, label?, used?, fields[{name, value, pointer, address}]}],
   edges[{from, field, to}], cursors[{name, array, index}], call_stack[], stdout_delta,
   checkpoint_tag?, issue?, annotation{title, explanation}}`.
   - It also produces the legacy `Step[]` the UI reads today (Phase 3 switches the renderer to
     frames).
   - Events: call / return / declare / assign / alloc / free / branch / loop / io / fault.
   - Checkpoints: `avl_imbalance:<node>:<balance>` when |bf| first reaches 2, `crash:<signal>`,
     and user `CC_CHECKPOINT("tag")`.
   - Cursors attach only to arrays the source actually indexes with that variable.
- Limits: 500 steps, 3 s wall clock, 64 MB heap, 256 frames deep, 4096 blocks.
- Interactive input: `scanf`/`getchar`/`getc`/`fgetc`/`fgets` are macro-wrapped. A read that runs past the
  provided stdin snapshots an `input` frame, prints `{"needs_input":1,"line":N}` and exits (code 7). The
  payload carries `needsInput` and `inputLine`, and the last step has `needsInput`. The console shows an inline
  field; the value is appended to stdin and the program re-runs, resuming at the same step (replay is
  deterministic). "End input" re-runs with `--stdin-eof` (`CC_STDIN_EOF=1`), so reads past the end return EOF.
  stdin is unbuffered binary, so `ftell(stdin)` per step gives exact consumption, which the serializer
  echoes into the console a whole typed line at a time.
- Tests: `python -m unittest tracer.tests.test_tracer -v` (37 end-to-end tests over
  `tracer/tests/programs/`).
- Debug helper: `python -m tracer.tests.show <file.c>` prints one line per frame.
- Toolchain: Clang 21.1.8 (MSYS2 UCRT64, installed 2026-11-28) plus GCC 15.2. **ASan is not
  available in UCRT64** (compiler-rt has no asan runtime). ASan needs MSYS2's CLANG64
  environment; that is a Phase 4 decision.

### AI tutor and voice (Gemini, added 2026-11-29)
- `lib/ai/gemini.ts` is a server-only REST client; the key lives in `.env.local` (`GEMINI_API_KEY`).
  - Text: `gemini-3.5-flash-lite`, minimal thinking (~2 s).
  - Speech: `gemini-3.8-flash-lite-tts`, voice `Kore`, returned as WAV.
  - Override with `GEMINI_MODEL`, `GEMINI_THINKING`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE`.
  - Send TTS plain text only: a style instruction in front of the text gets read aloud.
- Routes:
  - `/api/mentor`: Alex. Receives the last 10 chat turns plus the step context (`describeChanges`,
    `summarizeMemory` from `src/utils/stepFacts.ts`, and the detected structure names). On 503 the
    client answers offline from `lib/mock-data`.
  - `/api/narrate`: one warm spoken line per step, in windows of 16 (`hooks/useNarrationScript.ts`).
  - `/api/tts`: WAV audio, with an LRU cache. `src/utils/speakable.ts` first turns `->`, `==` and so
    on into words.
- `hooks/useSpeech.ts` plays Gemini audio at the playback speed (pitch kept), falls back to the browser
  voice, and splits mentor replies so the first sentence starts sooner. It reports `speaking` from the
  request until the line ends. Robustness rules (each fixed a real glitch):
  - every utterance/clip owns its timers and settles once, so a cancelled line's `interrupted` error
    cannot end or un-watch the next line;
  - the browser voice gets `speakable()` text, one sentence per utterance (Chrome cuts long ones at
    ~15 s), the utterance is kept referenced (Chrome loses callbacks of collected ones), and `speak()`
    right after `cancel()` is deferred 60 ms (Chrome drops it otherwise);
  - the watchdog starts long only after `onstart`, so a slow voice is not cut off mid-sentence;
  - a Gemini clip that fails after it started playing does not re-read the line in the browser voice.
- `Workbench` remembers the last narrated step line (`spokenKey`), so a rebuilt trace (live re-trace
  while editing) does not restart the same line.
- `usePlayback(total, 1, { holding, gapMs })`: with voice on, autoplay waits for the line, then
  advances after 450 ms at 1×. The stage's own `hold` (ListStage beats) still applies.
- **Free-tier quota:** Gemini TTS allows only **10 requests per model per day**, so `generateSpeech()`
  walks a model chain (`TTS_MODELS`, override with `GEMINI_TTS_MODELS`):
  1. `3.8-flash-lite-tts`
  2. `3.8-flash-tts`
  3. `3.1-flash-tts-preview`
  4. `2.5-flash-preview-tts`

  That is about 40 Gemini-voiced replies a day; `2.5-pro-preview-tts` has no free quota. A 429 blocks
  only that model until its `retryDelay`; any other failure stops at once (browser voice). Clips are
  cached by voice and text, whichever model made them. When all models are over quota, `/api/tts`
  returns a 429 with `Retry-After`. The client then stays on the browser voice, and `MentorPane` shows
  "using your device's voice until <time>" (`hooks/useVoiceQuota.ts`), suggesting Edge outside Edge.
  Real per-step Gemini voice still needs billing.
- Alex's replies are capped at ~50 words / 420 characters, so each spoken answer stays short.
- **scanf with voice on:**
  - The `needsInput` step is never narrated (or prefetched); only the console field shows.
  - `submitInput` records the typed value for that step index. After the re-run, the step that
    consumed it gets `inputReadLine()` (`src/utils/stepFacts.ts`), e.g. "You entered 21, so n now
    holds 21.", spoken at once instead of waiting for a Gemini line.
- **Voices:** Alex's replies use the Gemini voice (default `Achird`, with an automatic retry as `Kore`
  if a model rejects the name), one clip per reply. Step narration uses the most natural browser voice
  (`src/utils/voicePick.ts` prefers Edge "Natural/Online" neural voices, then "Google US English", and
  avoids "Desktop" voices) unless `NEXT_PUBLIC_GEMINI_NARRATION=on`.
- **Talking to Alex:** `hooks/useListening.ts` (browser speech recognition, Chrome/Edge) shows a live
  caption and sends the final sentence. Starting the mic calls `bargeIn` in `Workbench` (stop voice +
  pause playback). With **Hands-free** on in `MentorPane`, the mic reopens 400 ms after Alex finishes.
  Replies are spoken only when the AI voice switch is on.
- The Monaco editor bundle is served by the app (`app/monaco/vs/[...path]/route.ts` from
  `node_modules/monaco-editor/min/vs`, configured in `CodeEditor` via `loader.config`), not the jsdelivr CDN,
  so the editor works offline.
- Do not run `next build` while the dev server is running: they share `.next`, and the dev page then
  404s on its chunks until the dev server restarts.
- Tests: `src/utils/__tests__/tutor.test.ts` (speakable, step facts) and `voicePick.test.ts`.

### Engine I/O
`POST /api/run-trace { code, stdin }` → `python engine/main.py src.c --stdin stdin.txt` → GDB runs
`run < stdin > stdout`. stdin is always a file (empty when none), so `scanf` cannot hang the debugger.
The GDB engine is now only a fallback. Its heap walker follows `next` chains only, so trees
need the Phase 2 tracer.

### Data flow
`CodeEditor` (Monaco) → `Workbench.run()` / `useLiveTrace` (debounced auto-recompile with
`patchExecution` timeline splicing) → `requestTrace()` (`src/utils/runTrace.ts`) →
`POST /api/run-trace` → `python -m tracer.cli` → `{ success, trace: Step[], frames: TraceFrame[], diagnostics }` →
steps (each carrying `frame`) → `usePlayback` → `buildScenes(frames, view)` → `UniversalStage`
(or `ListStage` for pure linked-list traces).

## Target architecture

- **Frontend:** Next.js + deterministic state-machine renderer (SVG + Framer Motion springs,
  own layout math: Reingold–Tilford, Fruchterman–Reingold) + WebAudio and client-side VAD (`@ricky0123/vad-web`).
- **Backend:** NestJS with modules `sandbox/`, `trace/`, `gateway/` (`@nestjs/websockets`),
  `voice-ai/`, `debugger/`.
- **Execution & tracing:** isolated sandbox. Clang AST instrumentation (`TRACE_SNAPSHOT`
  hooks) or the existing GDB stepper. Build with GCC/ASan:
  `-fsanitize=address -g -fdiagnostics-format=json`.
- **Identity rule:** every heap/stack object's Node ID is its **memory address** (`0x...`).
  Pointers are directed edges. The renderer diffs `Frame[t]` against `Frame[t+1]` by address and
  interpolates positions, so moved nodes (AVL rotations, list reversal) glide instead of
  re-mounting.
- **Layouts (auto-detected from pointer shape):** arrays/queues with index cursors
  (`front`, `rear`, `i`, `j`). Singly/doubly linked lists. Binary trees, BST and AVL
  (Reingold–Tilford). Graphs (force-directed).
- **AI tutor:** bidirectional streaming audio with barge-in. Tool calls `pause_animation`,
  `step_animation`, `highlight_nodes`. Socratic "Stop & Ask" checkpoints driven by
  `checkpoint_tag` on frames.
- **Debugger:** GCC JSON diagnostics become Monaco markers. On an ASan crash, replay the last 3
  frames with dangling/NULL pointers in red, plus a plain-English explanation.

## Coding standards

- TypeScript strict. Shared types live in `lib/types.ts` (the future trace contract goes next to
  it). Pure logic (layout, diffing, mapping) lives in `src/utils/` as side-effect-free functions.
- One responsibility per component. Layout math stays out of JSX.
- Styling: Tailwind tokens in `tailwind.config.ts` (`obsidian`, `surface`, `line`, `gold`, `ink`,
  `danger`, `warn`, `ok`, `syn.*`). Prefer tokens over raw hex. Shared motion constants live in
  `src/utils/motionEase.ts` (`GLIDE_MS`, `DISSOLVE_MS`, `glideEase`).
- Motion: animate `transform`/`opacity` only, honor `prefers-reduced-motion`, and never leave an
  animation stuck halfway (always finish or snap).
- Accessibility: every control is labelled and every action has a keyboard path
  (Ctrl/Cmd+Enter = run, Space = play/pause, ←/→ = step).
- Server: validate and size-limit request bodies. Child processes get timeouts and `windowsHide`.
  Never execute student code outside the sandbox.

## Roadmap

- [x] **Phase 0** — Audit and this file.
- [x] **Phase 1** — UI/layout fixes, smoother motion, deterministic trace-player shell (editor,
  canvas, playback, tutor panel) driven by mock trace JSON.
- [x] **Phase 2** — `tracer/` (`sandbox/` + `trace/`): Clang AST instrumentation + C runtime emitting address-keyed frames.
- [x] **Phase 3** — Universal renderer: auto-layout detection, Reingold–Tilford, force graph, address-keyed morphing.
- [ ] **Phase 4** — NestJS WebSocket gateway, GCC JSON diagnostics, ASan crash replay.
- [ ] **Phase 5** — Voice streaming, VAD barge-in, AI tool calling, Socratic checkpoints.
