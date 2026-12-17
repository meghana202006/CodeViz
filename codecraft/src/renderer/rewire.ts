/**
 * Pointer fields a step rewired, for the "was -> now" cues on the stage: a ghost of the old
 * arrow and a caption such as `next: 20 → 40`. A function of the step alone (its frame and the
 * one before it), so stepping forward, backward or scrubbing shows the same cue.
 */
import type { TraceFrame } from '@/lib/trace';

export type Rewire = {
  /** `from|field`, the same key the stage uses for the arrow. */
  key: string;
  from: string;
  field: string;
  /** Old and new target node ids; null is NULL. */
  was: string | null;
  now: string | null;
  /** Caption text, e.g. "next: 20 → 40", "left: NULL → 30", "next: 40 → NULL". */
  caption: string;
};

const shortAddr = (value: string) => (value.startsWith('0x') && value.length > 7 ? `0x…${value.slice(-4)}` : value);

/** How a node reads in a caption: its first scalar value (its key), else a short address. */
export function nodeName(frame: TraceFrame, id: string | null): string {
  if (!id) return 'NULL';
  const node = frame.nodes.find((item) => item.id === id);
  const key = node?.fields.find((field) => !field.pointer && field.value !== '?')?.value;
  return key !== undefined && key.length <= 8 ? key : shortAddr(id);
}

/** Where a pointer field points: a node id, null for NULL, undefined when not at a drawn block. */
function targetOf(edges: Map<string, string | null>, from: string, field: string, value: string): string | null | undefined {
  const key = `${from}|${field}`;
  if (edges.has(key)) return edges.get(key) ?? null;
  return value === 'NULL' ? null : undefined;
}

/**
 * Pointer fields of blocks that live in both frames whose target changed, including to and from
 * NULL. A field written for the first time (garbage `?` before) is an initialisation, not a
 * rewire, and is left out.
 */
export function rewires(before: TraceFrame | undefined, after: TraceFrame): Rewire[] {
  if (!before) return [];
  const edgeMap = (frame: TraceFrame) => new Map(frame.edges.map((edge) => [`${edge.from}|${edge.field}`, edge.to]));
  const oldEdges = edgeMap(before);
  const newEdges = edgeMap(after);
  const oldNodes = new Map(before.nodes.map((node) => [node.id, node]));
  const out: Rewire[] = [];
  for (const node of after.nodes) {
    const prior = oldNodes.get(node.id);
    if (!prior || node.freed) continue;
    for (const field of node.fields) {
      if (!field.pointer) continue;
      const priorField = prior.fields.find((item) => item.name === field.name);
      if (!priorField || priorField.value === '?' || field.value === '?') continue;
      const was = targetOf(oldEdges, node.id, field.name, priorField.value);
      const now = targetOf(newEdges, node.id, field.name, field.value);
      if (was === undefined || now === undefined || was === now) continue;
      out.push({
        key: `${node.id}|${field.name}`,
        from: node.id,
        field: field.name,
        was,
        now,
        // Old target named as it read then; new target as it reads now.
        caption: `${field.name}: ${nodeName(before, was)} → ${nodeName(after, now)}`,
      });
    }
  }
  return out;
}
