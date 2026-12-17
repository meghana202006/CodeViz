/* ---------- Offline AI mentor (Phase 5 replaces this with a live model) ---------- */
export const MENTOR_SEED = [
  { id: 1, role: 'ai' as const, text: 'I follow the trace as you step. Ask about anything on screen, or use a suggestion below.' },
];

export const MENTOR_SUGGESTIONS = ['What happens on this step?', 'Why does the pointer change?', 'What is a memory leak?'];

/** Topic answers the offline mentor can give. Anything else is answered from the current step. */
export const MENTOR_TOPICS: { match: RegExp; reply: string }[] = [
  {
    match: /uninitiali[sz]ed|undefined behaviou?r|garbage/i,
    reply: 'A variable declared without a value is not zero: its bytes hold whatever was in that memory before. Reading it is undefined behaviour, so the program can print garbage, take the wrong branch, or behave differently on another machine or compiler. Give it a value when you declare it, for example int total = 0, and set every field of a fresh malloc block (or use calloc) before reading it.',
  },
  {
    match: /freed memory|use after free|dangling/i,
    reply: 'After free, the block goes back to the allocator, but your pointer still holds the old address. Reading through it is undefined behaviour: the memory may be reused by the next malloc and hold another variable\'s data. Set the pointer to NULL right after free so a mistake fails loudly.',
  },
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
