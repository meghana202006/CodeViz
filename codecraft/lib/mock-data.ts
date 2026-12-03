/* ---------- Offline AI mentor (Phase 5 replaces this with a live model) ---------- */
export const MENTOR_SEED = [
  { id: 1, role: 'ai' as const, text: 'I follow the trace as you step. Ask about anything on screen, or use a suggestion below.' },
];

export const MENTOR_SUGGESTIONS = ['What happens on this step?', 'Why does the pointer change?', 'What is a memory leak?'];

/** Topic answers the offline mentor can give. Anything else is answered from the current step. */
export const MENTOR_TOPICS: { match: RegExp; reply: string }[] = [
  {
    match: /\bleak/i,
    reply: 'A leak happens when heap memory is no longer reachable but was never freed. Walk the structure and call free on each node before the last pointer to it disappears.',
  },
  {
    match: /\bmalloc\b|\bnull\b/i,
    reply: 'malloc returns NULL when it cannot allocate. Writing through a NULL pointer crashes the program, so check the result before the first -> assignment.',
  },
  {
    match: /\bhead\b|\broot\b/i,
    reply: "head and root live in main's stack frame, so a helper function cannot change them directly. It returns the new address, and main stores it.",
  },
];

export const STDIN_DEFAULT = '';
