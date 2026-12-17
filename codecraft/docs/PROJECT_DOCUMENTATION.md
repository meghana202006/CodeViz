# CodeCraft: Project Documentation

**CodeCraft** is an interactive learning platform for Data Structures & Algorithms in **C**.
A student writes (or picks) a C program, CodeCraft really compiles and runs it, records every
change to memory, and replays the run as a smooth animation: arrays, stacks, queues, linked
lists, trees, graphs and recursion. An AI tutor ("Alex") explains each step, answers questions by
text or voice, and narrates the run aloud.

> Status: Phases 0–3 of the roadmap are complete (UI shell, real C tracer, universal renderer),
> plus the AI tutor and voice. Phase 4 (WebSocket gateway, ASan crash replay) and Phase 5 (streaming
> voice with tool calls) are planned. See [Roadmap](#11-roadmap).

---

## Contents

1. [Features](#1-features)
2. [Tech stack](#2-tech-stack)
3. [System architecture](#3-system-architecture)
4. [Complete workflow](#4-complete-workflow)
5. [How structures are detected and drawn](#5-how-structures-are-detected-and-drawn)
6. [Data formats](#6-data-formats)
7. [Project structure](#7-project-structure)
8. [Running the project](#8-running-the-project)
9. [Testing](#9-testing)
10. [Limits and known gaps](#10-limits-and-known-gaps)
11. [Roadmap](#11-roadmap)

---

## 1. Features

### 1.1 Code editor
- **Monaco editor** (the editor engine behind VS Code), with C syntax highlighting, a custom dark theme, and a
  bundle served by the app itself, so it works offline.
- **Current-line highlight** that follows playback, with an inline hint of what the line did
  (`head = 0x8000`).
- **Compiler diagnostics:** GCC errors and warnings are underlined in the code, with counts in the
  header and quick-fix hints in the tooltip.
- **Live re-trace:** while you type, the program is recompiled in the background after a short pause
  (about 0.5 s). The new trace is spliced into the timeline without losing your place.
- **Visualize Selection:** highlight some lines and click the button that appears. The animation then
  shows only the steps where those lines ran, grouped into numbered passes ("Pass 2/3 • Step 1/4").
  Variables and nodes that the selection doesn't touch are dimmed.

### 1.2 Running real C code
- **Any C program the user pastes** is compiled and actually executed. It isn't simulated.
- **Interactive input:** when the program reaches `scanf`, `getchar`, `fgets` or `getc` and no input
  has been given, the trace pauses and the Console shows an input field after the program's prompt.
  Pressing Enter continues the run from the same step. An **End input (EOF)** button acts like Ctrl+D.
- **Pre-filled input:** the **Input** tab holds the program's standard input. Typed values collect there
  automatically.
- **Console** that behaves like a terminal: program output plus echoed input, and the exit code.
- **Crash handling:** segfaults, divide-by-zero and aborts stop the trace on the faulting line with a red
  "Crash" banner. Double and invalid `free` calls are reported as issues.
- **Safety limits:** 500 steps, 3 seconds, 64 MB of heap and 256 nested calls per run. Infinite loops stop
  with a clear message.

### 1.3 Visualization
- **Automatic layout:** the app detects what each structure *is* from its pointers and draws it the right
  way. No manual view switching is needed (see [Section 5](#5-how-structures-are-detected-and-drawn)).
- **Supported structures:** arrays, matrices (2D arrays), array stacks and queues (including circular),
  singly linked lists, doubly linked lists, linked stacks, binary trees, BSTs, AVL trees, forests of trees
  (Huffman), adjacency lists, hash tables (chaining) and general graphs.
- **Address identity:** every object is tracked by its memory address, so when pointers change, nodes
  *move* smoothly instead of disappearing and reappearing. An AVL rotation shows nodes gliding to their
  new positions.
- **Linked-list choreography:** every pointer change plays as three beats:
  1. **Highlight** the pointer that's about to change.
  2. **Retarget:** the arrow swings over to its new target.
  3. **Settle:** the row slides into its new order.
- **Pointer badges:** variables like `head`, `curr`, `prev`, `top`, `front`, `rear`, `i` and `j` appear as
  colored pills over what they point to. The pointed-at item glows light yellow.
- **Array details:**
  - Cursors slide between cells.
  - Changed values roll in, and a value copied from another cell flies across.
  - Queues dim the cells outside `front..rear`.
  - Stacks are drawn upright, with push and pop animations.
  - Long unused tails of an array fold into a `+N` chip you can expand.
- **Freed memory** is shown as faded ghosts, with dangling pointers drawn as red dashed arrows.
- **AVL checkpoint:** when a node's balance factor reaches ±2, a red banner and a red ring mark it:
  "AVL imbalance at [10]: balance factor -2. A rotation is needed."
- **Recursion tree (Calls view):** every function call is a node showing its arguments and return value:
  - the running call pulses gold;
  - waiting calls are yellow;
  - finished calls turn green and show their return value, which flies up to the caller;
  - a call-stack rail shows frames being pushed and popped.
- **Recursion dock:** when recursion works on a data structure (for example a recursive BST insert), the
  structure keeps the main canvas and the call stack appears in a collapsible strip underneath.
- **View modes:** **Auto** (detect per structure), **Graph** (force-directed layout for everything) and
  **Calls** (function-call tree).
- **Camera:** auto-fit, scroll to zoom, drag to pan, and a **Fit** button.
- **Stack & Heap inspector:** every call frame with its variables and addresses, plus every heap block
  with its fields. Changed values flash.
- **Step Explainer:** the step's title, a plain-English explanation, the line being run, and what comes
  next.

### 1.4 Playback
- **Play/Pause**, step forward and back, jump to first and last, and a scrubber with tick marks.
- **Speeds:** 0.5×, 1× and 2×.
- **Keyboard:** **Space** plays or pauses, **← / →** step, and **Ctrl/Cmd + Enter** runs the trace.
- **Deterministic:** stepping backward or scrubbing always shows exactly the same picture as playing
  forward.

### 1.5 AI tutor and voice
- **Alex, the AI mentor:** ask anything about the current step by typing. Answers use the code, the
  step, what changed in memory, and the detected structures. Powered by **Google Gemini**. If Gemini is
  unavailable, an offline mentor answers from built-in topics and the current step.
- **Voice questions:** a microphone button uses browser speech recognition with a live caption.
  **Hands-free** mode reopens the mic after Alex answers.
- **Barge-in:** starting the mic stops the voice and pauses playback.
- **Spoken narration:** with **AI voice** on, every step is read aloud and playback waits for each line
  before moving on. Alex's replies use Gemini text-to-speech, and step narration uses the most natural
  browser voice available. Both fall back to the browser voice automatically.
- **Input-aware narration:** after the user types a value, the voice says, for example, "You entered 21,
  so n now holds 21."
- **Free-tier aware:** when the daily Gemini voice quota runs out, the app switches to the device voice
  and shows when Gemini voice will return.

### 1.6 Sample programs (20, grouped)

| Group | Samples |
|---|---|
| Arrays | Linear search · Bubble sort · Binary search |
| Linked lists | Push front · Delete a node · Reverse a list · Doubly linked list |
| Stacks & queues | Stack (array) · Stack (linked) · Circular queue |
| Trees | BST insert · BST inorder traversal · AVL rotations · Huffman coding |
| Recursion | Factorial · Fibonacci · Tower of Hanoi |
| Graphs & hashing | Graph BFS (adjacency list) · Graph DFS (adjacency matrix) · Hash table (chaining) |

Every sample is a normal C program. Users can edit any of them, or replace the code entirely with their
own.

### 1.7 Interface
- **Resizable panes:** drag the dividers between the panes. Sizes are remembered between visits.
- **Responsive layout:** desktop shows the panes side by side, and phones stack them.
- **Dark theme**, with motion that respects the "reduce motion" system setting. Every control is labelled
  and works from the keyboard.

---

## 2. Tech stack

### Frontend

| Technology | Version | Used for |
|---|---|---|
| **Next.js** (App Router) | 14.2 | Web app framework, pages and API routes |
| **React** | 18.3 | UI components |
| **TypeScript** | 5.6 (strict) | All frontend and API code |
| **Tailwind CSS** | 3.4 | Styling with design tokens (`obsidian`, `gold`, `ink`, …) |
| **Framer Motion** | 11.18 | Spring animations (stiffness 300, damping 28), animated SVG paths |
| **Monaco Editor** (`@monaco-editor/react`) | 0.57 | Code editor |
| **Radix UI** | — | Accessible dropdown, tabs, slider, switch and toggle group |
| **lucide-react** | 0.460 | Icons |
| **Web Speech API** | browser | Speech recognition (mic) and fallback speech synthesis |
| Own layout algorithms | — | Reingold–Tilford (trees), Fruchterman–Reingold (graphs), tidy call tree |

### Backend and execution

| Technology | Version | Used for |
|---|---|---|
| **Next.js API routes** (Node.js 22) | — | `/api/run-trace`, `/api/mentor`, `/api/narrate`, `/api/tts` |
| **Python** | 3.14 | The tracer pipeline (`tracer/`) and the fallback engine (`engine/`) |
| **Clang / LLVM** (MSYS2 UCRT64) | 21.1.8 | AST dump for instrumentation, and compiling the traced program |
| **GCC** (MSYS2) | 15.2 | Compile diagnostics (errors and warnings) |
| **GDB** | 17.1 | Fallback stepping engine only |
| **C runtime** (`cc_runtime.c`) | C11 | Records memory snapshots inside the running program |
| **Google Gemini API** | REST | AI mentor text and text-to-speech |

### Testing

| Tool | Tests |
|---|---|
| **Vitest** 2.1 | 120 tests: layout, structure detection, call tree, selection projection, voice helpers |
| **Python unittest** | 22 end-to-end tracer tests over real C programs |

---

## 3. System architecture

```mermaid
flowchart LR
    subgraph Browser["Browser (Next.js + React)"]
        E[Monaco editor] --> W[Workbench<br/>state and playback]
        W --> R[Renderer<br/>buildScenes]
        R --> U[UniversalStage / ListStage /<br/>RecursionStage]
        W --> C[Console / Input / Mentor panes]
        W --> V[Voice: useSpeech, useListening]
    end

    subgraph Server["Next.js API routes (Node)"]
        RT["/api/run-trace"]
        M["/api/mentor"]
        N["/api/narrate"]
        T["/api/tts"]
    end

    subgraph Tracer["Python tracer (tracer/)"]
        G[GCC diagnostics] --> A[Clang AST dump]
        A --> I[Instrumenter]
        I --> B[Compile with clang<br/>+ cc_runtime.c]
        B --> X[Run in sandbox]
        X --> S[Serializer]
    end

    W -- "code + stdin" --> RT --> Tracer
    S -- "frames + steps JSON" --> RT --> W
    C -- question --> M --> GM[(Gemini)]
    V -- text --> T --> GM
    W -- steps --> N --> GM
```

**Three parts:**
1. **Browser app:** the editor, the playback state machine, the renderer and the tutor UI. All animation
   is computed in the browser from the trace data.
2. **API routes:** thin Node endpoints. They validate requests, start the tracer, and call Gemini. API keys
   stay on the server.
3. **Tracer:** a Python pipeline that turns any C program into a list of address-keyed memory snapshots
   ("frames").

---

## 4. Complete workflow

### 4.1 Main path: from code to animation

```mermaid
sequenceDiagram
    actor User
    participant UI as Browser (Workbench)
    participant API as /api/run-trace
    participant TR as Tracer (Python)
    participant P as Instrumented program

    User->>UI: Write C code, click Run Trace
    UI->>API: POST { code, stdin, fileName }
    API->>TR: python -m tracer.cli source.c --stdin ...
    TR->>TR: 1. GCC compile check
    alt compile errors
        TR-->>UI: diagnostics (shown as squiggles)
    else compiles
        TR->>TR: 2. clang AST dump (JSON)
        TR->>TR: 3. insert hooks into the source
        TR->>TR: 4. compile with cc_runtime.c
        TR->>P: 5. run with stdin, limits, timeout
        P-->>TR: one JSON snapshot per step
        TR->>TR: 6. build frames + narration + checkpoints
        TR-->>API: { success, trace, frames, diagnostics }
        API-->>UI: JSON
        UI->>UI: 7. buildScenes() → layouts for every step
        UI->>User: 8. animate, highlight line, explain, narrate
    end
```

**Step by step:**

1. **The user writes or picks a C program** and clicks **Run Trace** (or presses Ctrl+Enter).
2. **The browser sends the code and the input text** to `POST /api/run-trace`. The route checks the size
   limits (128 KB of code, 64 KB of input) and writes both to a temporary folder.
3. **Compile check:** the tracer compiles the original code with GCC using `-Wall -Wextra`. Errors stop
   here and come back as diagnostics, which the editor underlines.
4. **Read the program's structure:** `clang -Xclang -ast-dump=json` produces the program's syntax tree:
   functions, statements, variable declarations and struct layouts.
5. **Instrument:** the tracer inserts small hook calls into a copy of the source, without adding any lines
   (so line numbers stay exact):
   - `__CC_FN` at the start of every function: records the call frame and pops it on any exit.
   - `__CC_SCOPE` in every block: local variables disappear when they go out of scope.
   - `__cc_step(line)` before every statement, inside every `if`/`while`/`for` condition, and in every
     `for` increment.
   - `__cc_local(...)` after every declaration, which registers the variable with its type.
   - `malloc`/`calloc`/`realloc`/`free` are replaced by a tracking allocator.
   - `scanf`/`getchar`/`fgets` are replaced by input-aware wrappers.
   - A type table (sizes and field offsets of every struct) is generated from the syntax tree.
6. **Compile and run:** the instrumented code and the runtime (`cc_runtime.c`) are compiled with Clang and
   run in a temporary folder, with a time limit, a step limit and a heap limit.
7. **Record snapshots:** at every hook the runtime follows pointers from all variables through the heap and
   writes one JSON line containing every frame, variable, heap block and field. Real addresses are
   replaced by stable virtual ones (heap from `0x8000`, stack frames from `0x7ffd0000`, globals from
   `0x4000`), so **the same program always gives the same trace**.
8. **Build frames:** the serializer turns the snapshots into canonical frames:
   - nodes keyed by address;
   - pointer edges;
   - index cursors;
   - a step type (call, assign, alloc, free, loop, io, …);
   - a plain-English title and explanation;
   - checkpoints such as AVL imbalance or a crash.
9. **Render:** the browser runs `buildScenes()` over *all* frames once. It detects each structure, lays it
   out, and keeps positions stable across steps.
10. **Play:** the user plays or steps through. Each step highlights its line in the editor, animates the
    canvas, updates the console and the Stack & Heap view, and (with voice on) is narrated.

### 4.2 Picking a sample
1. The user picks a sample from the grouped menu.
2. Its C code loads into the editor, and its saved trace (`public/samples/<id>.json`, made earlier by the
   real tracer) loads right away, so no compile wait is needed.
3. Editing the code switches to live tracing (Section 4.3).

### 4.3 Live re-trace while typing
1. Each keystroke resets a short timer (about 0.5 s).
2. When typing pauses, the code is traced in the background. Any request still running is cancelled.
3. The new trace is **spliced into the timeline**:
   - if the edit is ahead of the current line, only the future steps change;
   - otherwise the player stays on the same line in the new trace.
4. Compile errors appear as squiggles without interrupting playback.

### 4.4 Programs that read input (`scanf`)

```mermaid
sequenceDiagram
    actor User
    participant UI as Console
    participant TR as Tracer
    UI->>TR: run with stdin = ""
    TR-->>UI: trace ends with "Waiting for input on line 6"
    UI->>User: input field after "How many numbers? "
    User->>UI: types 2, presses Enter
    UI->>TR: run again with stdin = "2\n"
    TR-->>UI: longer trace (identical up to line 6)
    UI->>UI: resume at the same step and keep playing
```

1. When the program reads past the input it was given, the runtime records a "waiting for input" frame and
   stops.
2. The Console shows an input field right after the program's prompt.
3. The typed value is added to the input, and the program runs again. Because tracing is deterministic,
   every earlier step is identical, so playback continues from where the user was.
4. **End input (EOF)** re-runs the program so that reads past the end return EOF, which is useful for
   `while ((c = getchar()) != EOF)` loops.

### 4.5 Visualize Selection
1. The user highlights lines in the editor, and a **Visualize Selection** button appears.
2. The whole program still runs from `main()`, so memory built before the selection is already on the
   stage. Playback opens at the first step on the selected lines and stays between that step and the last
   one (the **window**). The frames on the selected lines are grouped into **passes** (each loop iteration or
   recursive re-entry is a new pass); steps in between show "Between passes". **Full run** in the selection
   pill plays the whole execution instead.
3. Variables and nodes outside the selection's reach (anything not within one pointer hop) are dimmed.
   Only the function that is running counts (plus globals), so a caller's variable with the same name
   stays dimmed.
4. The mentor is told about the selection, so questions are answered in that context.
5. **Selected lines that the program never runs** (its `main` never calls that function): the server sees
   the selection was not reached and drives the function directly. The file's own `main` is renamed out of
   the way with `#define main __cc_user_main`, and a driver `main` calls the function with sample data. A
   selection inside a function (just its loop) drives the whole function, and only the selected lines are
   shown. The sample data comes from the function's parameter types (`lib/seedDriver.ts`): a 3-node list for
   `Node *`, a 5-item array and its length for `int *a, int n`, small numbers and strings otherwise.
7. **Missing input never blocks a selection.** With an empty Input tab, every `scanf`/`fgets`/`getchar` gets
   a sample value matching its format (`tracer/trace/mock_input.py`), e.g. `5`, then `3 8 1 4 7`.
8. When inputs were generated, a banner on the stage says what was used (`head = [10 -> 20 -> 30]`,
   `stdin = 5 3 8 1 4`), can show the generated `main()`, and offers **Customize Inputs**: a form for the
   function's parameters, and/or the sample stdin placed in the Input tab to edit and run again.
6. **Code that cannot run alone** (no `main()`, e.g. just a `reverse()` function, or loose statements):
   the server builds a small harness, with Gemini or a built-in heuristic that creates sample data (a
   3-node list, a small tree, an array). It runs that harness on the real tracer (`lib/selectionHarness.ts`):
   - first the whole file stays on its own lines, with a driver `main` appended, or the loose statements
     wrapped in a `main` where they stand;
   - if that doesn't compile, only the includes/types plus the selection are used.
   Line numbers are mapped back to the user's file, and steps that only ran harness code are dropped.

### 4.5.1 Run to this line / run one function on its own
1. Right-click a line → **Run to this line** (Ctrl/Cmd+F10), or click **▶ Run fn()** on a function's signature.
2. If the program reaches the line, the trace opens at its first hit (`initialFrameIndex`).
3. If the function is never called (or there is no `main`), the server reads its parameters
   (`tracer.cli --describe`) and runs it at once with sample values (a 3-node list `10, 20, 30`, the array
   `5, 3, 8, 1, 4`, ...). **Customize Inputs** on the banner opens a form for your own values (list nodes,
   array items, numbers, strings); **Auto-Seed & Animate** goes back to the defaults.
4. `lib/seedDriver.ts` writes a wrapper `main` that builds that data and calls the function. It runs through the
   harness path, with the setup steps hidden.

### 4.5.2 Uninitialized memory and undefined behaviour
- Every variable and field has an `init_state`: `initialized`, `uninitialized` or `freed`. Values never written
  show as a dashed `?` and glow green the moment they are first written.
- Reading an uninitialized local, uninitialized heap bytes or freed memory adds a non-fatal `ub_warning` to that
  step. The stage shows an amber **Undefined behaviour** badge. **Why is this dangerous?** asks Alex to explain
  it (offline answers exist too).

### 4.6 Asking Alex (AI mentor)
1. The user types a question or speaks it into the mic.
2. The browser sends `/api/mentor`:
   - the question;
   - the last 10 messages;
   - the code;
   - the current step, what changed, a memory summary and the detected structures.
3. The server asks Gemini (key from `.env.local`). The reply is capped at about 50 words so it stays short
   when spoken.
4. The reply appears in the chat and, with voice on, is spoken through `/api/tts` (Gemini speech, cached).
   If Gemini fails, an offline answer is used instead.

### 4.7 Step narration (voice on)
1. `/api/narrate` writes one short spoken line per step, 16 steps at a time.
2. Playback waits for each line to finish, then pauses briefly before the next step.
3. Lines play at the chosen speed with the pitch kept. Starting the mic interrupts the voice (barge-in).

---

## 5. How structures are detected and drawn

Each step's memory is split into **connected structures**: nodes joined by pointers belong together.
Each structure is classified in this order:

| # | Detected as | Rule (simplified) | Drawn as |
|---|---|---|---|
| 1 | **Matrix / array / stack / queue** | A single array block. A `top`/`sp` cursor makes it a stack, a `front`/`rear` cursor makes it a queue, rows of `{…}` make it a matrix | Cells with sliding cursors; an upright stack; a queue with its live range; a grid |
| 2 | **Forest** | An array of pointers to tree nodes (Huffman) | The array on top, trees side by side below |
| 3 | **Buckets** | An array whose cells start chains | A hash table or adjacency list, with chains hanging under the cells |
| 4 | **Tree** | Every node has `left` and `right` | Reingold–Tilford tree with round nodes. Stays a tree even when lopsided or mid-rotation |
| 5 | **Doubly linked list** | Nodes have `prev` and `next` | A chain, with back-arrows routed under the row |
| 6 | **Singly linked list** | Each node has at most one pointer in and one out | A chain (upright when it's a linked stack) |
| 7 | **Tree** | One root, no cycles | Reingold–Tilford tree |
| 8 | **Graph** | Anything else | Force-directed layout, deterministic and stable between steps |

Key ideas:
- **Layouts are computed for the whole trace at once** (`buildScenes`), so the picture at any step never
  depends on how you got there.
- **Positions are keyed by address**, which is how moves animate.
- **Programs that only build linked lists** get the special three-beat list stage.

---

## 6. Data formats

### 6.1 TraceFrame (one per step; produced by the tracer)

```ts
{
  step: 12,
  line_number: 11,
  event: "assign",               // call | return | declare | assign | alloc | free | branch | loop | io | fault
  call_stack: ["main", "push_front"],
  stack_vars: [{ frame: "push_front", frame_depth: 1, name: "n", type: "Node *",
                 address: "0x7ffcfde8", value: "0x8000" }],
  nodes: [{ id: "0x8000", type: "Node", region: "heap", freed: false,
            fields: [{ name: "data", value: "10", pointer: false, address: "0x8000" },
                     { name: "next", value: "NULL", pointer: true, address: "0x8008" }] }],
  edges: [{ from: "0x8000", field: "next", to: null }],
  cursors: [{ name: "i", array: "0x7ffcffe8", index: 2 }],
  stdout_delta: "",
  checkpoint_tag: "avl_imbalance:0x8000:-2",   // optional
  return_value: "6",                            // optional, on return frames
  annotation: { title: "n->data = value;", explanation: "Changed n->data: ? → 10." }
}
```

### 6.2 API: `POST /api/run-trace`

**Request:** `{ code, stdin, fileName, stdinEof, selection?, targetLine?, targetFunction?, seedInputs? }`
(`selection` = `{ startLine, endLine, selectedText }`; `seedInputs` = values by parameter name, or `"auto"`)

**Response:**
```ts
{
  success: true,
  engine: "clang-instrumented",
  trace: Step[],          // simpler per-step view used by some panels
  frames: TraceFrame[],   // canonical frames used by the renderer
  diagnostics: [{ line, token, severity, message, fix? }],
  error?: string,         // e.g. "Crash on line 14 (SIGSEGV)" or "Stopped after 500 steps"
  needsInput?: true, inputLine?: 6,
  // Visualize Selection / run-to-line:
  window?: { start, end },          // first and last step on the selected lines
  initialFrameIndex?: number,       // run-to-line: first step on the target
  autoSeeded?: true,                // inputs were generated
  seedSummary?: "head = [10 -> 20 -> 30]; stdin = 5 3",
  harnessCode?: string,             // the generated driver main()
  mockStdin?: string,               // the sample stdin that was used
  seed?: { function, line, params, values }
}
```

---

## 7. Project structure

```
codecraft/
├── app/                         Next.js App Router
│   ├── page.tsx, layout.tsx     the single-page workbench
│   ├── api/run-trace/route.ts   runs the tracer (GDB engine as fallback)
│   ├── api/mentor/route.ts      Alex: Gemini chat answers
│   ├── api/narrate/route.ts     spoken lines for steps (Gemini)
│   ├── api/tts/route.ts         Gemini text-to-speech (WAV, cached)
│   └── monaco/vs/[...path]/     serves the Monaco editor bundle locally
├── components/
│   ├── workbench/Workbench.tsx  owns all state: steps, playback, panes, run, voice
│   ├── editor/CodeEditor.tsx    Monaco editor, diagnostics, Visualize Selection
│   ├── visualization/           UniversalStage, ListStage, RecursionStage, RecursionDock, ViewToggle
│   ├── inspector/               Stack & Heap view, Step Explainer
│   ├── terminal/                Console (with input field), Input (stdin), Mentor chat
│   ├── layout/                  Navbar (sample picker, voice, run), PlaybackBar, TabbedDrawer
│   └── ui/                      small primitives (resize handle, slider, tabs, switch)
├── src/
│   ├── renderer/                scene.ts (detection + layouts), geometry, callTree, badges, rewire (+ tests)
│   ├── utils/                   listModel, stepFrames (selection), stepFacts, runTrace, traceSchema, speakable, voicePick
│   └── hooks/                   useLiveTrace, useEditorSource, useMonacoTraceDecorations
├── hooks/                       usePlayback, useSpeech, useListening, useMentorChat, useNarrationScript, useVoiceQuota
├── lib/
│   ├── presets.ts               the 20 samples and their groups
│   ├── samples/*.c              sample C programs (traced by tracer/build_samples.py)
│   ├── traces/*.json            hand-written traces for the first linked-list/array/BST samples
│   ├── ai/gemini.ts             server-only Gemini REST client
│   ├── trace.ts, types.ts       data contracts (TraceFrame, Step)
│   └── mock-data.ts             offline mentor answers
├── public/samples/*.json        pre-traced samples, loaded instantly
├── tracer/                      Python tracer (the real engine)
│   ├── cli.py                   entry point: python -m tracer.cli
│   ├── build_samples.py         re-traces lib/samples/*.c into public/samples/
│   ├── sandbox/                 toolchain discovery, build, run with limits
│   ├── trace/                   ast_reader, ctypes_table, instrument, serialize
│   ├── trace/runtime/           cc_runtime.c / .h (snapshot runtime)
│   └── tests/                   22 end-to-end tests + 17 test programs
├── engine/                      older GCC + GDB stepping engine (fallback only)
├── docs/                        this documentation
└── CLAUDE.md                    detailed developer notes and rules
```

---

## 8. Running the project

### Prerequisites (Windows)
- **Node.js 22**
- **Python 3.14**, run as `python`
- **MSYS2** (UCRT64) with **GCC**, **Clang 21** and **GDB** under `D:\msys64\ucrt64\bin` (also found in
  `C:\msys64`, on `PATH`, or via `CODECRAFT_CLANG` and `CODECRAFT_GCC`)
- Optional: a **Gemini API key** for the AI mentor and voice. Without one, the offline mentor and the
  browser voice are used.

### Setup and run
```bash
cd codecraft
npm install
# optional, for AI features: create .env.local with
#   GEMINI_API_KEY=your-key
npx next dev -p 3100
```
Open **http://localhost:3100**.

### Environment variables

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | Enables Alex and Gemini voice |
| `GEMINI_MODEL`, `GEMINI_THINKING` | Override the text model and its thinking level |
| `GEMINI_TTS_VOICE`, `GEMINI_TTS_MODELS` | Override the voice and the text-to-speech model chain |
| `NEXT_PUBLIC_GEMINI_NARRATION=on` | Use Gemini voice for step narration too (uses more quota) |
| `CODECRAFT_ENGINE=gdb` | Force the old GDB engine instead of the tracer |
| `CODECRAFT_CLANG`, `CODECRAFT_GCC` | Paths to the compilers if they aren't found automatically |

### Useful commands

| Command | What it does |
|---|---|
| `npm run dev` / `npx next dev -p 3100` | Start the app |
| `npm run typecheck` | TypeScript check |
| `npm test` | Renderer and frontend tests (Vitest) |
| `npm run test:tracer` | Tracer end-to-end tests (Python) |
| `python -m tracer.build_samples` | Re-trace all samples after editing them or the tracer |
| `python -m tracer.tests.show file.c` | Print one line per traced step (debugging) |
| `npx next build` | Production build. **Stop the dev server first**, because both use `.next` |

---

## 9. Testing

- **Vitest (120 tests, 14 files):**
  - structure detection for every sample;
  - Reingold–Tilford ordering and centering;
  - AVL node identity across rotations;
  - force-layout separation and determinism;
  - no overlapping boxes on any step of real traces;
  - linked-list rewiring;
  - call tree;
  - selection projection;
  - text-to-speech text cleanup;
  - voice choice.
- **Python unittest (22 tests):** real C programs traced end to end:
  - arrays, queues and linked lists (push, delete, reverse);
  - BST and AVL, including the imbalance checkpoint and the rotation;
  - graphs;
  - recursion with globals;
  - `scanf` pausing and EOF;
  - a NULL-pointer crash, a double free and an infinite loop;
  - uninitialized variables;
  - compile errors;
  - determinism (the same program twice gives byte-identical frames).

---

## 10. Limits and known gaps

| Limit | Detail |
|---|---|
| Run size | 500 steps, 3 seconds, 64 MB heap and 256 nested calls per run |
| Snapshot size | Up to 64 elements per array or structure in one snapshot |
| One file | The program must be a single `.c` file (standard headers are fine) |
| Unusual C | Unions, bit-fields, function pointers and anonymous structs show as plain values |
| Memory errors | Use-after-free reads and buffer overflows aren't detected yet (needs AddressSanitizer, Phase 4) |
| Input | Each value typed re-runs the program (about 1.5 s); the result is identical up to that point |
| Sandbox | Programs run in a temporary folder with a minimal environment and limits, but without OS-level isolation (planned with the Phase 4 gateway) |
| AI voice | The Gemini free tier allows about 10 voice requests per model per day; after that the device voice is used |
| Big graphs | 100+ node graphs haven't been tested for speed |

---

## 11. Roadmap

| Phase | Scope | Status |
|---|---|---|
| 0 | Audit and developer notes | ✅ Done |
| 1 | UI fixes, responsive layout, trace player shell | ✅ Done |
| 2 | Clang-instrumented C tracer with address-keyed frames | ✅ Done |
| 3 | Universal renderer: auto-detection, tree and graph layouts, morphing | ✅ Done |
| — | AI tutor (Gemini), narration, voice input, interactive `scanf`, Visualize Selection | ✅ Done |
| 4 | NestJS WebSocket gateway, GCC JSON diagnostics, AddressSanitizer crash replay with explanations | Planned (CLANG64 toolchain already installed) |
| 5 | Streaming voice with barge-in, AI tool calls (pause, step, highlight), Socratic "Stop & Ask" checkpoints | Planned |

For implementation details and coding rules, see [`CLAUDE.md`](../CLAUDE.md).
