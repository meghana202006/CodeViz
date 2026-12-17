import arrayTrace from '@/lib/traces/array.json';
import bstTrace from '@/lib/traces/bst.json';
import listTrace from '@/lib/traces/linked-list.json';
import deleteTrace from '@/lib/traces/list-delete.json';
import reverseTrace from '@/lib/traces/list-reverse.json';
import { parseRunTracePayload } from '@/src/utils/runTrace';
import { parseTraceFile } from '@/src/utils/traceSchema';
import type { CuratedPresetId, PresetId, SamplePresetId, Step, ViewMode } from './types';

/**
 * Sample programs, grouped by topic for the picker.
 * - Curated samples (lib/traces/*.json) carry hand-written step explanations and load instantly.
 * - Generated samples are plain C (lib/samples/<id>.c) traced ahead of time by the real tracer
 *   (`python -m tracer.build_samples`) into public/samples/<id>.json, fetched when picked. Their
 *   layout is detected from the memory shape alone, exactly as for the student's own code.
 */

export const PRESET_GROUPS = ['Arrays', 'Linked lists', 'Stacks & queues', 'Trees', 'Recursion', 'Graphs & hashing'] as const;
export type PresetGroup = (typeof PRESET_GROUPS)[number];

export type PresetMeta = {
  id: PresetId;
  label: string;
  group: PresetGroup;
  /** One line under the label in the picker: what the animation shows. */
  blurb: string;
  /** Canvas view the sample opens in. */
  view: ViewMode;
};

export type Preset = PresetMeta & {
  fileName: string;
  source: string;
  /** Trace shown before the first Run Trace. Same shape the engine returns. */
  steps: Step[];
};

export const PRESET_LIST: PresetMeta[] = [
  { id: 'array', label: 'Linear search', group: 'Arrays', blurb: 'Index i walks the cells', view: 'auto' },
  { id: 'bubble-sort', label: 'Bubble sort', group: 'Arrays', blurb: 'Neighbours swap, i and j sweep', view: 'auto' },
  { id: 'binary-search', label: 'Binary search', group: 'Arrays', blurb: 'mid halves the range', view: 'auto' },

  { id: 'linked-list', label: 'Push front', group: 'Linked lists', blurb: 'malloc a node, relink head', view: 'auto' },
  { id: 'list-delete', label: 'Delete a node', group: 'Linked lists', blurb: 'Bypass, then free', view: 'auto' },
  { id: 'list-reverse', label: 'Reverse a list', group: 'Linked lists', blurb: 'prev, curr, next rewire', view: 'auto' },
  { id: 'dlist', label: 'Doubly linked list', group: 'Linked lists', blurb: 'prev and next both ways', view: 'auto' },

  { id: 'stack-array', label: 'Stack (array)', group: 'Stacks & queues', blurb: 'push and pop at top', view: 'auto' },
  { id: 'stack-list', label: 'Stack (linked)', group: 'Stacks & queues', blurb: 'New node goes on top', view: 'auto' },
  { id: 'queue-circular', label: 'Circular queue', group: 'Stacks & queues', blurb: 'front and rear wrap around', view: 'auto' },

  { id: 'tree', label: 'BST insert', group: 'Trees', blurb: 'Smaller left, larger right', view: 'auto' },
  { id: 'bst-inorder', label: 'BST inorder traversal', group: 'Trees', blurb: 'Recursion prints sorted keys', view: 'auto' },
  { id: 'avl', label: 'AVL rotations', group: 'Trees', blurb: 'Rebalance with left/right rotations', view: 'auto' },
  { id: 'huffman', label: 'Huffman coding', group: 'Trees', blurb: 'Merge the two smallest, put the tree back', view: 'auto' },

  { id: 'factorial', label: 'Factorial', group: 'Recursion', blurb: 'Calls stack up, products come back', view: 'auto' },
  { id: 'fibonacci', label: 'Fibonacci', group: 'Recursion', blurb: 'Each call branches into two', view: 'auto' },
  { id: 'hanoi', label: 'Tower of Hanoi', group: 'Recursion', blurb: 'Move n-1, move one, move n-1', view: 'auto' },

  { id: 'graph-bfs', label: 'Graph BFS (adjacency list)', group: 'Graphs & hashing', blurb: 'Queue visits level by level', view: 'auto' },
  { id: 'graph-matrix', label: 'Graph DFS (adjacency matrix)', group: 'Graphs & hashing', blurb: '2D array of edges, recursion', view: 'auto' },
  { id: 'hash-table', label: 'Hash table (chaining)', group: 'Graphs & hashing', blurb: 'key % 5 picks the bucket', view: 'auto' },
];

const CURATED: Record<CuratedPresetId, unknown> = {
  'linked-list': listTrace,
  'list-delete': deleteTrace,
  'list-reverse': reverseTrace,
  array: arrayTrace,
  tree: bstTrace,
};

const isCurated = (id: PresetId): id is CuratedPresetId => id in CURATED;

export const presetMeta = (id: PresetId): PresetMeta => PRESET_LIST.find((item) => item.id === id) ?? PRESET_LIST[0];

/** A curated sample, available synchronously (used for the first paint). */
export function getCuratedPreset(id: CuratedPresetId): Preset {
  const file = parseTraceFile(CURATED[id]);
  return { ...presetMeta(id), fileName: file.fileName, source: file.source, steps: file.steps };
}

/** `{ version: 1, file_name, source, payload }` written by tracer/build_samples.py. */
export function parseSampleFile(id: SamplePresetId, raw: unknown): Preset {
  if (typeof raw !== 'object' || raw === null) throw new Error(`${id}: sample file is not an object`);
  const file = raw as { version?: unknown; file_name?: unknown; source?: unknown; payload?: unknown };
  if (file.version !== 1 || typeof file.file_name !== 'string' || typeof file.source !== 'string') {
    throw new Error(`${id}: sample file needs version 1, file_name and source`);
  }
  const result = parseRunTracePayload(file.payload, true);
  if (!result.success) throw new Error(`${id}: ${result.error ?? 'sample trace is empty'}`);
  return { ...presetMeta(id), fileName: file.file_name, source: file.source, steps: result.trace };
}

const loaded = new Map<SamplePresetId, Promise<Preset>>();

/** Any sample: curated ones at once, generated ones fetched once and then cached. */
export function loadPreset(id: PresetId): Promise<Preset> {
  if (isCurated(id)) return Promise.resolve(getCuratedPreset(id));
  let pending = loaded.get(id);
  if (!pending) {
    pending = fetch(`/samples/${id}.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`${id}: sample not found (${res.status})`);
        return res.json() as Promise<unknown>;
      })
      .then((raw) => parseSampleFile(id, raw));
    // A failed fetch can be retried next time.
    pending.catch(() => loaded.delete(id));
    loaded.set(id, pending);
  }
  return pending;
}
