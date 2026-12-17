/** Samples with hand-written explanations, bundled in lib/traces/. */
export type CuratedPresetId = 'linked-list' | 'list-delete' | 'list-reverse' | 'array' | 'tree';
/** Plain C samples in lib/samples/, pre-traced into public/samples/ by `python -m tracer.build_samples`. */
export type SamplePresetId =
  | 'bubble-sort' | 'binary-search' | 'dlist' | 'stack-array' | 'stack-list' | 'queue-circular'
  | 'bst-inorder' | 'avl' | 'huffman' | 'graph-bfs' | 'graph-matrix' | 'hash-table'
  | 'factorial' | 'fibonacci' | 'hanoi';
export type PresetId = CuratedPresetId | SamplePresetId;
/**
 * 'auto' detects each structure's layout (and adds the recursion tree when calls recurse);
 * 'graph' forces a force-directed layout for everything; 'calls' shows the function-call tree.
 */
export type ViewMode = 'auto' | 'graph' | 'calls';

export type Var = { name: string; type: string; value: string; addr: string };
export type Frame = { fn: string; vars: Var[] };
export type HeapLink = { field: string; target: string };
export type HeapNode = { addr: string; data: string; next: string; links?: HeapLink[] };

/** An index variable that points into an array (i, j, front, rear, top...). */
export type ArrayCursor = { name: string; index: number };
/** A contiguous array, keyed by its base address. Element k lives at addr + k * sizeof(element). */
export type ArrayState = { name: string; addr: string; values: string[]; cursors: ArrayCursor[] };

/** One snapshot of the (mock) program. A real tracer will emit the same shape. */
export type Step = {
  line: number;
  title: string;
  detail: string;
  frames: Frame[]; // outermost first (main is frames[0])
  heap: HeapNode[];
  out: string[];
  err?: string;
  active?: string; // heap address that just changed
  hint?: string; // inline debugger value shown at the end of the line
  /** Arrays with their index cursors. Optional: the array view can also read `{a, b, c}` values from vars. */
  arrays?: ArrayState[];
  /** Tutor checkpoint from the tracer, e.g. "avl_imbalance:0x8000:-2" or "crash:SIGSEGV". */
  checkpoint?: string;
  /** This step is the program waiting at scanf/getchar/fgets for input that was not provided. */
  needsInput?: boolean;
  /** Canonical address-keyed frame from the tracer (absent for hand-written samples). */
  frame?: import('./trace').TraceFrame;
};

export type Diagnostic = {
  line: number;
  token: string;
  severity: 'error' | 'warning';
  message: string;
  fix?: string;
  /** The whole line with the compiler's own correction applied. */
  suggestion?: string;
};

export type ChatMessage = { id: number; role: 'user' | 'ai'; text: string };

export type SelectionRange = {
  startLine: number;
  endLine: number;
  selectedText: string;
};
