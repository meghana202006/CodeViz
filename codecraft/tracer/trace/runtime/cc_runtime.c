/*
 * CodeCraft tracing runtime: records every frame, local, global and heap block
 * by (virtual) address and writes one JSON object per execution step.
 *
 * Output (CC_TRACE_PATH, one JSON object per line):
 *   {"i":1,"line":17,"kind":0,"event":"stmt","out":42,"depth":1,
 *    "frames":[{"fn":"main","line":16,"vars":[{"n":"head","t":"Node *","a":"0x7ffcfff8","v":"0x8000","k":7}]}],
 *    "heap":[{"a":"0x8000","size":16,"line":10,"freed":0,"type":"struct Node","count":1,
 *             "fields":[{"n":"data","v":"10","p":0,"a":"0x8000","t":"int"}, ...]}]}
 *   {"crash":"SIGSEGV","line":22,"ub":""}  on a fatal signal (ub: what the line was doing wrong, if known)
 *   {"limit":"steps"}                  when the step budget runs out
 *   {"error":"double_free","line":25}  misuse of the allocator (the call is ignored)
 *
 * Determinism: real addresses never leave this file. Heap blocks get bump-allocated
 * virtual addresses in allocation order; locals get addresses from their frame depth
 * and declaration order. Freed blocks are never returned to the system, so virtual
 * addresses are never reused and dangling pointers can be shown safely.
 */
#include "cc_runtime.h"

#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#endif

#define MAX_BLOCKS 4096
#define MAX_LOCALS 4096
#define MAX_FRAMES 256
#define MAX_WORK 16384
#define MAX_ELEMS 64
#define PATTERN 0xBE

typedef struct {
  unsigned char *real;
  size_t size;
  unsigned long long vaddr;
  int freed, line, type;
  size_t count;
  int seen, referenced;
} Block;

typedef struct {
  const char *name;
  unsigned char *addr;
  int type, frame, uninit;
  unsigned long long vaddr;
  unsigned char snap[16];
  size_t snaplen;
} Local;

typedef struct {
  const char *fn;
  int decl_line, pending_line, pending_kind, started, local_base;
  unsigned long long vbase;
  /* The value this call is returning (set by __cc_ret_value just before the frame pops). */
  char ret[64];
  int has_ret;
  /* Undefined behaviour seen while running pending_line (a read of uninitialized or freed memory). */
  char ub[160];
} Frame;

typedef struct { const void *p; int tid; } Work;

static Block blocks[MAX_BLOCKS];
static int nblocks;
static Local locals[MAX_LOCALS];
static int nlocals;
static Frame frames[MAX_FRAMES];
static int nframes;
static Work work[MAX_WORK];
static int nwork;

static unsigned long long heap_bump = 0x8000ULL, global_bump = 0x4000ULL;
static size_t heap_live, heap_total, heap_limit = 64u << 20;
static int steps, max_steps = 500, initialized, finished, last_line;
/* Set when the learner pressed "End input": reads past the end then return EOF like a closed terminal. */
static int stdin_closed;
static FILE *trace;
static const char *pending_tag;
/* Return value of the frame being popped, written into its "return" snapshot. */
static const char *pending_ret;
static char pending_error[96];
/* UB warning for the line the next snapshot shows. */
static char pending_ub[160];

/* ------------------------------------------------------------ helpers */

static const cc_type *T(int id) { return (id >= 0 && id < __cc_ntypes) ? &__cc_types[id] : NULL; }
static size_t round_up(size_t n, size_t to) { return (n + to - 1) / to * to; }

static void jstr(const char *s) {
  fputc('"', trace);
  for (; *s; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') { fputc('\\', trace); fputc(c, trace); }
    else if (c < 0x20) fprintf(trace, "\\u%04x", c);
    else fputc(c, trace);
  }
  fputc('"', trace);
}

static Block *block_of(const void *ptr) {
  const unsigned char *p = (const unsigned char *)ptr;
  for (int i = nblocks - 1; i >= 0; i--) {
    Block *b = &blocks[i];
    size_t span = b->size ? b->size : 1;
    if (p >= b->real && p < b->real + span) return b;
  }
  return NULL;
}

static Local *local_of(const void *ptr) {
  const unsigned char *p = (const unsigned char *)ptr;
  for (int i = nlocals - 1; i >= 0; i--) {
    const cc_type *t = T(locals[i].type);
    size_t span = (t && t->size) ? t->size : 1;
    if (p >= locals[i].addr && p < locals[i].addr + span) return &locals[i];
  }
  return NULL;
}

static int readable(const void *p, size_t *avail) {
#ifdef _WIN32
  MEMORY_BASIC_INFORMATION mbi;
  if (!VirtualQuery(p, &mbi, sizeof mbi) || mbi.State != MEM_COMMIT) return 0;
  if (mbi.Protect & (PAGE_GUARD | PAGE_NOACCESS)) return 0;
  if (!(mbi.Protect & (PAGE_READONLY | PAGE_READWRITE | PAGE_WRITECOPY | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE))) return 0;
  *avail = (size_t)((const unsigned char *)mbi.BaseAddress + mbi.RegionSize - (const unsigned char *)p);
  return 1;
#else
  (void)p; (void)avail;
  return 0;
#endif
}

static void quote_text(char *o, size_t n, const char *s, size_t max) {
  size_t k = 0;
  if (n < 4) { if (n) o[0] = 0; return; }
  o[k++] = '"';
  for (size_t i = 0; i < max && s[i] && k + 3 < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c == '\n') { if (k + 4 >= n) break; o[k++] = '\\'; o[k++] = 'n'; }
    else o[k++] = (c >= 32 && c < 127) ? (char)c : '.';
  }
  o[k++] = '"';
  o[k] = 0;
}

/** Virtual address for a real pointer. Returns 0 when the target is not tracked. */
static int vmap(const void *p, char *out, size_t n) {
  if (!p) { snprintf(out, n, "NULL"); return 1; }
  Block *b = block_of(p);
  if (b) { snprintf(out, n, "0x%llx", b->vaddr + (unsigned long long)((const unsigned char *)p - b->real)); return 1; }
  Local *l = local_of(p);
  if (l) { snprintf(out, n, "0x%llx", l->vaddr + (unsigned long long)((const unsigned char *)p - l->addr)); return 1; }
  return 0;
}

static int all_pattern(const unsigned char *a, size_t n) {
  if (!n) return 0;
  for (size_t i = 0; i < n; i++) if (a[i] != PATTERN) return 0;
  return 1;
}

/* ------------------------------------------------------------ formatting */

static void fmt_value(char *o, size_t n, const unsigned char *a, int tid, int depth, int heap);

static void fmt_ptr(char *o, size_t n, const void *p, int elem) {
  if (vmap(p, o, n)) return;
  const cc_type *et = T(elem);
  size_t avail = 0;
  if (et && et->kind == CC_K_CHAR && readable(p, &avail)) {
    quote_text(o, n, (const char *)p, avail < 48 ? avail : 48);
    return;
  }
  snprintf(o, n, "0x?");
}

static void fmt_value(char *o, size_t n, const unsigned char *a, int tid, int depth, int heap) {
  const cc_type *t = T(tid);
  if (!t) { snprintf(o, n, "..."); return; }
  if (heap && t->kind != CC_K_STRUCT && t->kind != CC_K_ARRAY && all_pattern(a, t->size)) { snprintf(o, n, "?"); return; }
  switch (t->kind) {
    case CC_K_INT: {
      long long v = 0;
      if (t->size == 1) { signed char x; memcpy(&x, a, 1); v = x; }
      else if (t->size == 2) { short x; memcpy(&x, a, 2); v = x; }
      else if (t->size == 4) { int x; memcpy(&x, a, 4); v = x; }
      else { long long x; memcpy(&x, a, 8); v = x; }
      snprintf(o, n, "%lld", v);
      return;
    }
    case CC_K_UINT: {
      unsigned long long v = 0;
      if (t->size == 1) { unsigned char x; memcpy(&x, a, 1); v = x; }
      else if (t->size == 2) { unsigned short x; memcpy(&x, a, 2); v = x; }
      else if (t->size == 4) { unsigned int x; memcpy(&x, a, 4); v = x; }
      else { memcpy(&v, a, 8); }
      snprintf(o, n, "%llu", v);
      return;
    }
    case CC_K_CHAR: {
      signed char c; memcpy(&c, a, 1);
      if (c >= 32 && c < 127 && c != '\'' && c != '\\') snprintf(o, n, "'%c'", c);
      else snprintf(o, n, "%d", (int)c);
      return;
    }
    case CC_K_BOOL: { unsigned char c; memcpy(&c, a, 1); snprintf(o, n, "%s", c ? "true" : "false"); return; }
    case CC_K_FLOAT: { float f; memcpy(&f, a, sizeof f); snprintf(o, n, "%g", (double)f); return; }
    case CC_K_DOUBLE: {
      if (t->size == sizeof(double)) { double d; memcpy(&d, a, sizeof d); snprintf(o, n, "%g", d); }
      else { long double d; memcpy(&d, a, sizeof d); snprintf(o, n, "%g", (double)d); }
      return;
    }
    case CC_K_PTR: { void *p; memcpy(&p, a, sizeof p); fmt_ptr(o, n, p, t->elem); return; }
    case CC_K_FNPTR: snprintf(o, n, "fn"); return;
    case CC_K_ARRAY: {
      const cc_type *et = T(t->elem);
      if (!et || !et->size) { snprintf(o, n, "{...}"); return; }
      if (et->kind == CC_K_CHAR) {
        size_t len = t->len ? t->len : 0;
        size_t k = 0;
        while (k < len && a[k]) k++;
        if (k < len) { quote_text(o, n, (const char *)a, k); return; }
      }
      if (depth > 1) { snprintf(o, n, "{...}"); return; }
      size_t used = 0;
      used += (size_t)snprintf(o + used, n - used, "{");
      size_t shown = t->len < 16 ? t->len : 16;
      for (size_t i = 0; i < shown && used + 8 < n; i++) {
        char item[64];
        fmt_value(item, sizeof item, a + i * et->size, t->elem, depth + 1, heap);
        used += (size_t)snprintf(o + used, n - used, "%s%s", i ? ", " : "", item);
      }
      if (t->len > shown && used + 6 < n) used += (size_t)snprintf(o + used, n - used, ", ...");
      if (used + 2 < n) snprintf(o + used, n - used, "}");
      return;
    }
    case CC_K_STRUCT: {
      if (depth > 1 || !t->nfields) { snprintf(o, n, "{...}"); return; }
      size_t used = (size_t)snprintf(o, n, "{");
      for (int i = 0; i < t->nfields && i < 4 && used + 8 < n; i++) {
        char item[64];
        fmt_value(item, sizeof item, a + t->fields[i].offset, t->fields[i].type, depth + 1, heap);
        used += (size_t)snprintf(o + used, n - used, "%s%s=%s", i ? ", " : "", t->fields[i].name, item);
      }
      if (t->nfields > 4 && used + 6 < n) used += (size_t)snprintf(o + used, n - used, ", ...");
      if (used + 2 < n) snprintf(o + used, n - used, "}");
      return;
    }
    default: snprintf(o, n, "..."); return;
  }
}

/* ------------------------------------------------------------ heap typing */

static void push_work(const void *p, int tid) {
  if (!p || nwork >= MAX_WORK) return;
  work[nwork].p = p;
  work[nwork].tid = tid;
  nwork++;
}

/** Queue every pointer stored inside the object at `a`. */
static void scan_value(const unsigned char *a, int tid, int heap) {
  const cc_type *t = T(tid);
  if (!t) return;
  if (t->kind == CC_K_PTR) {
    if (heap && all_pattern(a, sizeof(void *))) return;
    void *p; memcpy(&p, a, sizeof p);
    push_work(p, t->elem);
  } else if (t->kind == CC_K_ARRAY) {
    const cc_type *et = T(t->elem);
    if (!et || !et->size) return;
    for (size_t i = 0; i < t->len; i++) scan_value(a + i * et->size, t->elem, heap);
  } else if (t->kind == CC_K_STRUCT) {
    for (int i = 0; i < t->nfields; i++) scan_value(a + t->fields[i].offset, t->fields[i].type, heap);
  }
}

/** A typed pointer reaches a block: the first one at offset 0 decides the block's type. */
static void reach(const void *p, int tid) {
  Block *b = block_of(p);
  if (!b) return;
  b->referenced = 1;
  if (b->freed) return;
  const cc_type *et = T(tid);
  if (et && et->size && et->kind != CC_K_UNKNOWN && (const unsigned char *)p == b->real && b->type < 0) {
    b->type = tid;
    b->count = b->size / et->size;
    if (!b->count) b->count = 1;
  }
  if (b->seen || b->type < 0) return;
  b->seen = 1;
  const cc_type *bt = T(b->type);
  for (size_t i = 0; i < b->count; i++) scan_value(b->real + i * bt->size, b->type, 1);
}

/* ------------------------------------------------------------ emission */

static void emit_field(const char *name, const unsigned char *a, int tid, int heap, int unknown) {
  const cc_type *t = T(tid);
  char value[256], addr[40];
  if (unknown) snprintf(value, sizeof value, "?");
  else fmt_value(value, sizeof value, a, tid, 0, heap);
  if (!vmap(a, addr, sizeof addr)) snprintf(addr, sizeof addr, "0x?");
  fputs("{\"n\":", trace); jstr(name);
  fputs(",\"v\":", trace); jstr(value);
  fprintf(trace, ",\"p\":%d,\"a\":\"%s\",\"t\":", t && t->kind == CC_K_PTR ? 1 : 0, addr);
  jstr(t ? t->name : "?");
  /* Arrays inside structs (a queue's items[]): also list each element so they can be drawn as cells. */
  const cc_type *et = t && t->kind == CC_K_ARRAY ? T(t->elem) : NULL;
  if (et && et->size && et->kind != CC_K_STRUCT && et->kind != CC_K_ARRAY) {
    fputs(",\"elems\":[", trace);
    for (size_t i = 0; i < t->len && i < MAX_ELEMS; i++) {
      char item[96], item_addr[40];
      if (unknown) snprintf(item, sizeof item, "?");
      else fmt_value(item, sizeof item, a + i * et->size, t->elem, 1, heap);
      if (!vmap(a + i * et->size, item_addr, sizeof item_addr)) snprintf(item_addr, sizeof item_addr, "0x?");
      if (i) fputc(',', trace);
      fputs("{\"v\":", trace); jstr(item);
      fprintf(trace, ",\"a\":\"%s\",\"p\":%d}", item_addr, et->kind == CC_K_PTR ? 1 : 0);
    }
    fputc(']', trace);
  }
  fputc('}', trace);
}

/** Fields of an aggregate: struct members, or [i] elements of an array. */
static void emit_fields(const unsigned char *a, int tid, size_t count, int heap, int unknown) {
  const cc_type *t = T(tid);
  fputc('[', trace);
  if (!t) { fputc(']', trace); return; }
  int first = 1;
  char name[48];
  if (count > 1) {
    for (size_t i = 0; i < count && i < MAX_ELEMS; i++) {
      if (!first) fputc(',', trace);
      first = 0;
      snprintf(name, sizeof name, "[%u]", (unsigned)i);
      emit_field(name, a + i * t->size, tid, heap, unknown);
    }
  } else if (t->kind == CC_K_STRUCT) {
    for (int i = 0; i < t->nfields; i++) {
      if (!first) fputc(',', trace);
      first = 0;
      emit_field(t->fields[i].name, a + t->fields[i].offset, t->fields[i].type, heap, unknown);
    }
  } else if (t->kind == CC_K_ARRAY) {
    const cc_type *et = T(t->elem);
    for (size_t i = 0; et && et->size && i < t->len && i < MAX_ELEMS; i++) {
      if (!first) fputc(',', trace);
      first = 0;
      snprintf(name, sizeof name, "[%u]", (unsigned)i);
      emit_field(name, a + i * et->size, t->elem, heap, unknown);
    }
  } else {
    emit_field("value", a, tid, heap, unknown);
  }
  fputc(']', trace);
}

static void emit_var(Local *l) {
  const cc_type *t = T(l->type);
  if (l->uninit && memcmp(l->addr, l->snap, l->snaplen) != 0) l->uninit = 0;
  char value[256];
  if (l->uninit) snprintf(value, sizeof value, "?");
  else fmt_value(value, sizeof value, l->addr, l->type, 0, 0);
  fputs("{\"n\":", trace); jstr(l->name);
  fputs(",\"t\":", trace); jstr(t ? t->name : "?");
  fprintf(trace, ",\"a\":\"0x%llx\",\"v\":", l->vaddr);
  jstr(value);
  fprintf(trace, ",\"k\":%d", t ? t->kind : CC_K_UNKNOWN);
  if (t && (t->kind == CC_K_ARRAY || t->kind == CC_K_STRUCT)) {
    fputs(",\"fields\":", trace);
    emit_fields(l->addr, l->type, 1, 0, l->uninit);
  }
  fputc('}', trace);
}

static void snapshot(int line, int kind, const char *event) {
  if (!trace || finished > 1) return;
  if (++steps > max_steps) {
    fputs("{\"limit\":\"steps\"}\n", trace);
    fflush(trace);
    fflush(stdout);
    _Exit(3);
  }
  fflush(stdout);
  long out = ftell(stdout);
  long in = ftell(stdin);

  for (int i = 0; i < nblocks; i++) { blocks[i].seen = 0; blocks[i].referenced = 0; }
  nwork = 0;
  for (int i = 0; i < nlocals; i++) scan_value(locals[i].addr, locals[i].type, 0);
  while (nwork > 0) {
    Work w = work[--nwork];
    const cc_type *pt = T(w.tid);
    (void)pt;
    reach(w.p, w.tid);
  }

  fprintf(trace, "{\"i\":%d,\"line\":%d,\"kind\":%d,\"event\":\"%s\",\"out\":%ld,\"in\":%ld,\"depth\":%d", steps, line, kind, event, out, in, nframes);
  if (pending_tag) { fputs(",\"tag\":", trace); jstr(pending_tag); pending_tag = NULL; }
  if (pending_ret) { fputs(",\"ret\":", trace); jstr(pending_ret); pending_ret = NULL; }
  if (pending_error[0]) { fputs(",\"error\":", trace); jstr(pending_error); pending_error[0] = 0; }
  if (pending_ub[0]) { fputs(",\"ub\":", trace); jstr(pending_ub); pending_ub[0] = 0; }

  fputs(",\"frames\":[", trace);
  int wrote_frame = 0;
  int has_globals = 0;
  for (int i = 0; i < nlocals; i++) if (locals[i].frame < 0) { has_globals = 1; break; }
  if (has_globals) {
    fputs("{\"fn\":\"global\",\"line\":0,\"vars\":[", trace);
    int first = 1;
    for (int i = 0; i < nlocals; i++) {
      if (locals[i].frame >= 0) continue;
      if (!first) fputc(',', trace);
      first = 0;
      emit_var(&locals[i]);
    }
    fputs("]}", trace);
    wrote_frame = 1;
  }
  for (int f = 0; f < nframes; f++) {
    if (wrote_frame) fputc(',', trace);
    wrote_frame = 1;
    fputs("{\"fn\":", trace); jstr(frames[f].fn);
    fprintf(trace, ",\"line\":%d,\"vars\":[", frames[f].decl_line);
    int first = 1;
    for (int i = 0; i < nlocals; i++) {
      if (locals[i].frame != f) continue;
      if (!first) fputc(',', trace);
      first = 0;
      emit_var(&locals[i]);
    }
    fputs("]}", trace);
  }

  fputs("],\"heap\":[", trace);
  int first = 1;
  for (int i = 0; i < nblocks; i++) {
    Block *b = &blocks[i];
    if (b->freed && !b->referenced) continue;
    if (!first) fputc(',', trace);
    first = 0;
    const cc_type *bt = T(b->type);
    fprintf(trace, "{\"a\":\"0x%llx\",\"size\":%u,\"line\":%d,\"freed\":%d,\"count\":%u,\"type\":", b->vaddr, (unsigned)b->size, b->line, b->freed, (unsigned)b->count);
    if (bt) jstr(bt->name); else fputs("null", trace);
    fputs(",\"fields\":", trace);
    if (b->freed || !bt) fputs("[]", trace);
    else emit_fields(b->real, b->type, b->count, 1, 0);
    fputc('}', trace);
  }
  fputs("]}\n", trace);
  fflush(trace);
}

/* ------------------------------------------------------------ lifecycle */

static const char *event_for(int kind) {
  switch (kind) {
    case CC_COND_IF: return "branch";
    case CC_COND_LOOP:
    case CC_LOOP_INC: return "loop";
    default: return "stmt";
  }
}

static void at_exit(void) {
  if (finished || !trace) return;
  finished = 1;
  snapshot(last_line, CC_STMT, "exit");
  finished = 2;
  fputs("{\"end\":1}\n", trace);
  fflush(trace);
}

static void on_signal(int sig) {
  const char *name = sig == SIGSEGV ? "SIGSEGV" : sig == SIGFPE ? "SIGFPE" : sig == SIGABRT ? "SIGABRT" : sig == SIGILL ? "SIGILL" : "SIGNAL";
  int line = nframes ? frames[nframes - 1].pending_line : last_line;
  if (trace) {
    fprintf(trace, "{\"crash\":\"%s\",\"line\":%d,\"ub\":", name, line);
    jstr(nframes ? frames[nframes - 1].ub : "");
    fputs("}\n", trace);
    fflush(trace);
  }
  fflush(stdout);
  _Exit(5);
}

static void cc_init(void) {
  if (initialized) return;
  initialized = 1;
  const char *path = getenv("CC_TRACE_PATH");
  trace = path ? fopen(path, "wb") : NULL;
  if (!trace) trace = stderr;
  const char *limit = getenv("CC_MAX_STEPS");
  if (limit && atoi(limit) > 0) max_steps = atoi(limit);
  const char *closed = getenv("CC_STDIN_EOF");
  stdin_closed = closed && closed[0] == '1';
  const char *heap = getenv("CC_HEAP_LIMIT");
  if (heap && atol(heap) > 0) heap_limit = (size_t)atol(heap);
  /* Unbuffered binary stdin: ftell(stdin) is then the exact number of bytes the program consumed,
     so each step knows which typed input it read (for the console echo). */
#ifdef _WIN32
  _setmode(_fileno(stdin), _O_BINARY);
#endif
  setvbuf(stdin, NULL, _IONBF, 0);
  signal(SIGSEGV, on_signal);
  signal(SIGFPE, on_signal);
  signal(SIGABRT, on_signal);
  signal(SIGILL, on_signal);
  atexit(at_exit);
  __cc_register_globals();
}

int __cc_enter(const char *fn, int line) {
  cc_init();
  if (nframes >= MAX_FRAMES) {
    fprintf(trace, "{\"limit\":\"depth\",\"line\":%d}\n", line);
    fflush(trace);
    fflush(stdout);
    _Exit(4);
  }
  Frame *f = &frames[nframes];
  f->fn = fn;
  f->decl_line = line;
  f->pending_line = line;
  f->pending_kind = CC_STMT;
  f->started = 0;
  f->has_ret = 0;
  f->ret[0] = 0;
  f->ub[0] = 0;
  f->local_base = nlocals;
  f->vbase = 0x7ffd0000ULL - (unsigned long long)nframes * 0x200ULL;
  nframes++;
  return 0;
}

void __cc_leave(int *token) {
  (void)token;
  if (!nframes) return;
  Frame *f = &frames[nframes - 1];
  if (f->started) {
    if (f->has_ret) pending_ret = f->ret;
    if (f->ub[0]) { memcpy(pending_ub, f->ub, sizeof pending_ub); f->ub[0] = 0; }
    snapshot(f->pending_line, f->pending_kind, "return");
    pending_ret = NULL;
  }
  last_line = f->pending_line;
  nlocals = f->local_base;
  nframes--;
}

/*
 * `return e;` in a non-void function becomes `return __CC_RET(e);`: the value is formatted
 * here (cls comes from _Generic in the prelude) and shown when the frame pops.
 * cls: 1 signed, 2 unsigned, 3 char, 4 pointer, 5 bool, 6 float, 7 double, 8 long double.
 */
void __cc_ret_value(int cls, const void *p, size_t size) {
  if (!nframes || !p) return;
  Frame *f = &frames[nframes - 1];
  char *o = f->ret;
  size_t n = sizeof f->ret;
  o[0] = 0;
  switch (cls) {
    case 1: {
      long long v = size == 1 ? *(const signed char *)p : size == 2 ? *(const short *)p : size == 4 ? *(const int *)p : *(const long long *)p;
      snprintf(o, n, "%lld", v);
      break;
    }
    case 2: {
      unsigned long long v = size == 1 ? *(const unsigned char *)p : size == 2 ? *(const unsigned short *)p : size == 4 ? *(const unsigned int *)p : *(const unsigned long long *)p;
      snprintf(o, n, "%llu", v);
      break;
    }
    case 3: {
      char c = *(const char *)p;
      if (c >= 32 && c < 127 && c != '\'' && c != '\\') snprintf(o, n, "'%c'", c); else snprintf(o, n, "%d", (int)c);
      break;
    }
    case 4: { void *q; memcpy(&q, p, sizeof q); fmt_ptr(o, n, q, -1); break; }
    case 5: snprintf(o, n, "%s", *(const unsigned char *)p ? "true" : "false"); break;
    case 6: snprintf(o, n, "%g", (double)*(const float *)p); break;
    case 7: snprintf(o, n, "%g", *(const double *)p); break;
    case 8: snprintf(o, n, "%g", (double)*(const long double *)p); break;
    default: break;
  }
  f->has_ret = o[0] != 0;
}

int __cc_step(int line, int kind) {
  cc_init();
  if (!nframes) { snapshot(line, kind, event_for(kind)); last_line = line; return 0; }
  Frame *f = &frames[nframes - 1];
  if (!f->started) {
    f->started = 1;
    snapshot(f->decl_line, CC_STMT, "call");
  } else {
    if (f->ub[0]) { memcpy(pending_ub, f->ub, sizeof pending_ub); f->ub[0] = 0; }
    snapshot(f->pending_line, f->pending_kind, event_for(f->pending_kind));
  }
  f->pending_line = line;
  f->pending_kind = kind;
  last_line = line;
  return 0;
}

int __cc_scope_enter(void) { return nlocals; }

void __cc_scope_exit(int *mark) {
  int floor = nframes ? frames[nframes - 1].local_base : 0;
  int keep = *mark < floor ? floor : *mark;
  if (keep < nlocals) nlocals = keep;
}

static void place_local(Local *l) {
  const cc_type *t = T(l->type);
  size_t size = (t && t->size) ? t->size : 8;
  if (l->frame < 0) return;
  unsigned long long used = 0;
  for (int i = frames[l->frame].local_base; i < nlocals && &locals[i] != l; i++) {
    const cc_type *ot = T(locals[i].type);
    used += round_up((ot && ot->size) ? ot->size : 8, 8);
  }
  l->vaddr = frames[l->frame].vbase - used - round_up(size, 8);
}

int __cc_local(const char *name, void *addr, int type, int has_init) {
  cc_init();
  int frame = nframes - 1;
  for (int i = nlocals - 1; i >= 0 && locals[i].frame == frame; i--) {
    if (locals[i].addr == addr && strcmp(locals[i].name, name) == 0) {
      locals[i].type = type;
      return 0;
    }
  }
  if (nlocals >= MAX_LOCALS) return 0;
  Local *l = &locals[nlocals++];
  const cc_type *t = T(type);
  l->name = name;
  l->addr = (unsigned char *)addr;
  l->type = type;
  l->frame = frame;
  l->snaplen = (t && t->size) ? (t->size < sizeof l->snap ? t->size : sizeof l->snap) : 0;
  memcpy(l->snap, addr, l->snaplen);
  l->uninit = !has_init && l->snaplen > 0;
  place_local(l);
  return 0;
}

int __cc_global(const char *name, void *addr, int type) {
  if (nlocals >= MAX_LOCALS) return 0;
  Local *l = &locals[nlocals++];
  const cc_type *t = T(type);
  l->name = name;
  l->addr = (unsigned char *)addr;
  l->type = type;
  l->frame = -1;
  l->uninit = 0;
  l->snaplen = 0;
  l->vaddr = global_bump;
  global_bump += round_up((t && t->size) ? t->size : 8, 16);
  return 0;
}

void __cc_checkpoint(const char *tag) { pending_tag = tag; }

/*
 * The statement about to run reads `label` (size bytes at addr). Never fatal: notes undefined
 * behaviour for this line when the bytes were never written (a local declared without a value,
 * malloc'd memory still holding the fill pattern) or belong to a freed block.
 */
int __cc_read(const void *addr, size_t size, const char *label) {
  if (!nframes || !addr) return 0;
  Frame *f = &frames[nframes - 1];
  if (f->ub[0]) return 0;
  Local *l = local_of(addr);
  if (l) {
    const cc_type *t = T(l->type);
    /* Only exact when the whole variable fits the change snapshot. */
    if (l->frame < 0 || !t || !t->size || t->size > l->snaplen) return 0;
    if (l->uninit && memcmp(l->addr, l->snap, l->snaplen) != 0) l->uninit = 0;
    if (l->uninit) snprintf(f->ub, sizeof f->ub, "Reading uninitialized variable '%s'", label);
    return 0;
  }
  Block *b = block_of(addr);
  if (!b) return 0;
  const unsigned char *p = (const unsigned char *)addr;
  if (b->freed) { snprintf(f->ub, sizeof f->ub, "Reading freed memory '%s'", label); return 0; }
  if (size && p + size <= b->real + b->size && all_pattern(p, size))
    snprintf(f->ub, sizeof f->ub, "Reading uninitialized heap memory '%s'", label);
  return 0;
}

/* Addresses this low are NULL plus a field offset. */
static int near_null(const void *p) { return (size_t)p < 4096; }

/*
 * The statement about to run uses `label[index]`. Never fatal: notes an index outside the array.
 * `extent` is the array's size in bytes when the compiler knows it; 0 means `base` is a pointer, whose
 * block or variable is looked up. `slack` is 1 for `&a[n]`, which may point one past the end.
 */
int __cc_bounds(const void *base, long long index, size_t elem, size_t extent, int slack, const char *label) {
  if (!nframes || !elem) return 0;
  Frame *f = &frames[nframes - 1];
  if (f->ub[0]) return 0;
  long long low = 0, count;
  if (extent) {
    count = (long long)(extent / elem);
  } else {
    const unsigned char *p = (const unsigned char *)base, *start;
    size_t size;
    if (near_null(base)) { snprintf(f->ub, sizeof f->ub, "Following the NULL pointer '%s'", label); return 0; }
    Block *b = block_of(base);
    if (b) { start = b->real; size = b->size; }
    else {
      Local *l = local_of(base);
      const cc_type *t = l ? T(l->type) : NULL;
      if (!t || !t->size) return 0;
      start = l->addr;
      size = t->size;
    }
    low = -(long long)((size_t)(p - start) / elem);
    count = (long long)((size - (size_t)(p - start)) / elem);
  }
  if (index < low || index >= count + slack)
    snprintf(f->ub, sizeof f->ub, "Index %lld is outside the array '%s' (valid: %lld to %lld)", index, label, low, count - 1);
  return 0;
}

/* The statement about to follow `label` (`label->x`, `*label`): notes a NULL pointer, or (freed = 1) a freed block. */
int __cc_deref(const void *ptr, int freed, const char *label) {
  if (!nframes) return 0;
  Frame *f = &frames[nframes - 1];
  if (f->ub[0]) return 0;
  if (!freed) {
    if (near_null(ptr)) snprintf(f->ub, sizeof f->ub, "Following the NULL pointer '%s'", label);
    return 0;
  }
  Block *b = block_of(ptr);
  if (b && b->freed) snprintf(f->ub, sizeof f->ub, "Using freed memory through '%s'", label);
  return 0;
}

/* ------------------------------------------------------------ interactive input */

/*
 * A read that runs out of provided input does not silently continue with garbage:
 * the trace stops here, records a "waiting for input" frame, and exits. The app asks
 * the learner for a value and re-runs with it appended (tracing is deterministic, so
 * the replay reaches this read again and continues past it).
 */
static void need_input(int line) {
  fflush(stdout);
  snapshot(line, CC_STMT, "input");
  if (trace) {
    fprintf(trace, "{\"needs_input\":1,\"line\":%d}\n", line);
    fflush(trace);
  }
  finished = 2;
  _Exit(7);
}

static int count_conversions(const char *fmt) {
  int n = 0;
  for (; *fmt; fmt++) {
    if (*fmt != '%') continue;
    fmt++;
    if (!*fmt) break;
    if (*fmt == '%' || *fmt == '*') continue;
    n++;
  }
  return n;
}

int __cc_scanf(int line, const char *fmt, ...) {
  cc_init();
  va_list ap;
  va_start(ap, fmt);
  int result = vscanf(fmt, ap);
  va_end(ap);
  if (!stdin_closed && feof(stdin) && (result == EOF || result < count_conversions(fmt))) need_input(line);
  return result;
}

int __cc_getchar(int line) {
  cc_init();
  int c = getchar();
  if (c == EOF && !stdin_closed && feof(stdin)) need_input(line);
  return c;
}

int __cc_fgetc(FILE *stream, int line) {
  cc_init();
  int c = fgetc(stream);
  if (c == EOF && stream == stdin && !stdin_closed && feof(stdin)) need_input(line);
  return c;
}

char *__cc_fgets(char *buffer, int size, FILE *stream, int line) {
  cc_init();
  char *result = fgets(buffer, size, stream);
  if (!result && stream == stdin && !stdin_closed && feof(stdin)) need_input(line);
  return result;
}

/* ------------------------------------------------------------ allocator */

static void note_error(const char *what, int line) {
  snprintf(pending_error, sizeof pending_error, "%s@%d", what, line);
}

void *__cc_malloc(size_t n, int line) {
  cc_init();
  if (nblocks >= MAX_BLOCKS || heap_live + n > heap_limit || heap_total + n > heap_limit * 4) return NULL;
  unsigned char *p = (unsigned char *)malloc(n ? n : 1);
  if (!p) return NULL;
  memset(p, PATTERN, n ? n : 1);
  Block *b = &blocks[nblocks++];
  memset(b, 0, sizeof *b);
  b->real = p;
  b->size = n;
  b->vaddr = heap_bump;
  b->line = line;
  b->type = -1;
  heap_bump += round_up(n ? n : 1, 16) + 16;
  heap_live += n;
  heap_total += n;
  return p;
}

void *__cc_calloc(size_t n, size_t m, int line) {
  if (m && n > (size_t)-1 / m) return NULL;
  unsigned char *p = (unsigned char *)__cc_malloc(n * m, line);
  if (p) memset(p, 0, n * m);
  return p;
}

static Block *live_block_at(const void *p) {
  for (int i = nblocks - 1; i >= 0; i--) if (blocks[i].real == p && !blocks[i].freed) return &blocks[i];
  return NULL;
}

void *__cc_realloc(void *p, size_t n, int line) {
  if (!p) return __cc_malloc(n, line);
  Block *old = live_block_at(p);
  if (!old) { note_error("invalid_realloc", line); return NULL; }
  unsigned char *q = (unsigned char *)__cc_malloc(n, line);
  if (!q) return NULL;
  old = live_block_at(p);
  memcpy(q, p, old->size < n ? old->size : n);
  __cc_free(p, line);
  return q;
}

void __cc_free(void *p, int line) {
  if (!p) return;
  Block *b = live_block_at(p);
  if (!b) {
    for (int i = nblocks - 1; i >= 0; i--) {
      if (blocks[i].real == p) { note_error("double_free", line); return; }
    }
    note_error("invalid_free", line);
    return;
  }
  /* Keep the memory: addresses stay unique and dangling pointers stay safe to show. */
  b->freed = 1;
  heap_live -= b->size;
}
