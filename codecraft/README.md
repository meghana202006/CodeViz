# CodeCraft

Learn Data Structures & Algorithms in C by watching your own code run. CodeCraft really compiles and
runs any C program, records every change to memory, and animates it: arrays, stacks, queues, linked
lists, trees (BST/AVL), graphs and recursion. An AI tutor explains each step by text or voice.

## Quick start

```bash
npm install
npx next dev -p 3100      # then open http://localhost:3100
```

You need Node.js 22, Python 3.14, and MSYS2 with GCC, Clang 21 and GDB. For the AI mentor and voice, put
`GEMINI_API_KEY=...` in `.env.local` (optional; without it, an offline mentor is used).

## Shortcuts
Ctrl/Cmd + Enter runs a trace, ← / → step, Space plays or pauses.

## Documentation
- **[docs/PROJECT_DOCUMENTATION.md](docs/PROJECT_DOCUMENTATION.md)**: features, complete workflow, tech
  stack, architecture, data formats, setup and limits.
- [CLAUDE.md](CLAUDE.md): detailed developer notes and coding rules.

## Checks
```bash
npm run typecheck
npm test               # renderer and frontend (Vitest)
npm run test:tracer    # C tracer end to end (Python)
```
