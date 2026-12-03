#define CC_NO_OVERRIDES
#include "memory_tracer.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_TRACKED_BLOCKS 128
#define MAX_STACK_DEPTH    16
#define MAX_VARS_PER_FRAME 16

typedef struct {
    void *real_ptr;
    char virt_addr[32];
    size_t size;
    int is_freed;
    int alloc_line;
    int initialized;
} TrackedBlock;

typedef struct {
    char name[32];
    char type[32];
    const void *real_addr;
    int type_kind; // 0 = int, 1 = pointer, 2 = custom string
    char custom_val[64];
    char virt_addr[32];
} TrackedVar;

typedef struct {
    char fn[32];
    int line;
    int var_count;
    TrackedVar vars[MAX_VARS_PER_FRAME];
} FrameInfo;

// Engine global state
static TrackedBlock g_blocks[MAX_TRACKED_BLOCKS];
static int g_block_count = 0;

static FrameInfo g_frame_stack[MAX_STACK_DEPTH];
static int g_frame_depth = 0;

static CC_Step g_steps[CC_MAX_STEPS];
static int g_step_count = 0;

static char g_accum_out[CC_MAX_OUTPUT_LINES][128];
static int g_accum_out_count = 0;

static char g_current_active[32] = "";
static int g_initialized = 0;
static int g_finalized = 0;

static void safe_copy(char *dest, size_t dest_sz, const char *src) {
    if (!dest || dest_sz == 0) return;
    if (!src) { dest[0] = '\0'; return; }
    size_t i = 0;
    while (i + 1 < dest_sz && src[i] != '\0') {
        dest[i] = src[i];
        i++;
    }
    dest[i] = '\0';
}

static const char* lookup_virt_addr(const void *ptr) {
    if (!ptr) return "NULL";
    for (int i = 0; i < g_block_count; i++) {
        if (g_blocks[i].real_ptr == ptr && !g_blocks[i].is_freed) {
            return g_blocks[i].virt_addr;
        }
    }
    return NULL;
}

void cc_init(void) {
    if (g_initialized) return;
    g_initialized = 1;
    g_block_count = 0;
    g_frame_depth = 0;
    g_step_count = 0;
    g_accum_out_count = 0;
    g_current_active[0] = '\0';
    g_finalized = 0;
    atexit(cc_finalize_trace);
}

void cc_enter_frame(const char *fn, int line) {
    cc_init();
    if (g_frame_depth >= MAX_STACK_DEPTH) return;

    FrameInfo *f = &g_frame_stack[g_frame_depth];
    safe_copy(f->fn, sizeof(f->fn), fn ? fn : "unknown");
    f->line = line;
    f->var_count = 0;
    g_frame_depth++;
}

void cc_exit_frame(int line) {
    (void)line;
    if (g_frame_depth > 0) {
        g_frame_depth--;
    }
}

void cc_track_var(const char *name, const char *type, const void *addr, int type_kind) {
    if (g_frame_depth <= 0) return;
    FrameInfo *f = &g_frame_stack[g_frame_depth - 1];

    // Check if already registered
    for (int i = 0; i < f->var_count; i++) {
        if (strcmp(f->vars[i].name, name) == 0) {
            f->vars[i].real_addr = addr;
            f->vars[i].type_kind = type_kind;
            return;
        }
    }

    if (f->var_count >= MAX_VARS_PER_FRAME) return;

    TrackedVar *v = &f->vars[f->var_count];
    safe_copy(v->name, sizeof(v->name), name);
    safe_copy(v->type, sizeof(v->type), type);

    v->real_addr = addr;
    v->type_kind = type_kind;
    v->custom_val[0] = '\0';

    // Assign realistic virtual stack address
    uint32_t base_addr = 0x7ffd40 - ((g_frame_depth - 1) * 0x30) - (f->var_count * 0x08);
    snprintf(v->virt_addr, sizeof(v->virt_addr), "0x%x", base_addr);

    f->var_count++;
}

void cc_set_var_value(const char *name, const char *value_str) {
    if (g_frame_depth <= 0) return;
    FrameInfo *f = &g_frame_stack[g_frame_depth - 1];
    for (int i = 0; i < f->var_count; i++) {
        if (strcmp(f->vars[i].name, name) == 0) {
            safe_copy(f->vars[i].custom_val, sizeof(f->vars[i].custom_val), value_str ? value_str : "?");
            f->vars[i].type_kind = 2; // custom string
            return;
        }
    }
}

void* cc_malloc(size_t size, int line, const char *tag) {
    cc_init();
    (void)tag;
    void *ptr = malloc(size);
    if (!ptr) return NULL;

    if (g_block_count < MAX_TRACKED_BLOCKS) {
        TrackedBlock *b = &g_blocks[g_block_count];
        b->real_ptr = ptr;
        b->size = size;
        b->is_freed = 0;
        b->alloc_line = line;
        b->initialized = 0;

        // Assign clean 16-byte aligned virtual addresses: 0x8000, 0x8020, 0x8040...
        uint32_t virt = 0x8000 + (g_block_count * 0x20);
        snprintf(b->virt_addr, sizeof(b->virt_addr), "0x%04x", virt);

        safe_copy(g_current_active, sizeof(g_current_active), b->virt_addr);
        g_block_count++;
    }

    return ptr;
}

void* cc_calloc(size_t num, size_t size, int line) {
    size_t total = num * size;
    void *ptr = cc_malloc(total, line, "calloc");
    if (ptr) {
        memset(ptr, 0, total);
        if (g_block_count > 0) {
            g_blocks[g_block_count - 1].initialized = 1;
        }
    }
    return ptr;
}

void* cc_realloc(void *ptr, size_t new_size, int line) {
    if (!ptr) return cc_malloc(new_size, line, "realloc");
    if (new_size == 0) {
        cc_free(ptr, line);
        return NULL;
    }

    void *new_ptr = realloc(ptr, new_size);
    if (!new_ptr) return NULL;

    for (int i = 0; i < g_block_count; i++) {
        if (g_blocks[i].real_ptr == ptr) {
            g_blocks[i].real_ptr = new_ptr;
            g_blocks[i].size = new_size;
            return new_ptr;
        }
    }

    // New block if not found
    if (g_block_count < MAX_TRACKED_BLOCKS) {
        TrackedBlock *b = &g_blocks[g_block_count++];
        b->real_ptr = new_ptr;
        b->size = new_size;
        b->is_freed = 0;
        b->alloc_line = line;
        b->initialized = 1;
        snprintf(b->virt_addr, sizeof(b->virt_addr), "0x%04x", 0x8000 + ((g_block_count - 1) * 0x20));
    }
    return new_ptr;
}

void cc_free(void *ptr, int line) {
    if (!ptr) return;
    for (int i = 0; i < g_block_count; i++) {
        if (g_blocks[i].real_ptr == ptr) {
            if (g_blocks[i].is_freed) {
                char err_buf[128];
                snprintf(err_buf, sizeof(err_buf), "Double free detected for block at %s", g_blocks[i].virt_addr);
                cc_report_error(line, err_buf);
                return;
            }
            g_blocks[i].is_freed = 1;
            free(ptr);
            return;
        }
    }
    free(ptr);
}

void cc_set_active(const char *addr) {
    if (!addr) {
        g_current_active[0] = '\0';
    } else {
        safe_copy(g_current_active, sizeof(g_current_active), addr);
    }
}

void cc_report_error(int line, const char *msg) {
    cc_init();
    if (g_step_count >= CC_MAX_STEPS) return;

    CC_Step *s = &g_steps[g_step_count];
    memset(s, 0, sizeof(CC_Step));
    s->line = line;
    safe_copy(s->title, sizeof(s->title), "Runtime Error");
    safe_copy(s->detail, sizeof(s->detail), msg ? msg : "An unexpected runtime error occurred.");
    safe_copy(s->err, sizeof(s->err), msg ? msg : "Runtime error");

    // Copy frames
    s->frame_count = g_frame_depth;
    for (int fi = 0; fi < g_frame_depth; fi++) {
        CC_Frame *df = &s->frames[fi];
        FrameInfo *sf = &g_frame_stack[fi];
        safe_copy(df->fn, sizeof(df->fn), sf->fn);
        df->var_count = sf->var_count;
        for (int vi = 0; vi < sf->var_count; vi++) {
            safe_copy(df->vars[vi].name, sizeof(df->vars[vi].name), sf->vars[vi].name);
            safe_copy(df->vars[vi].type, sizeof(df->vars[vi].type), sf->vars[vi].type);
            safe_copy(df->vars[vi].value, sizeof(df->vars[vi].value), sf->vars[vi].custom_val);
            safe_copy(df->vars[vi].addr, sizeof(df->vars[vi].addr), sf->vars[vi].virt_addr);
        }
    }

    g_step_count++;
    cc_finalize_trace();
    exit(0);
}

int cc_printf(const char *format, ...) {
    cc_init();
    char buffer[256];
    va_list args;
    va_start(args, format);
    int written = vsnprintf(buffer, sizeof(buffer), format, args);
    va_end(args);

    // Remove trailing newline for clean UI lines
    size_t len = strlen(buffer);
    if (len > 0 && buffer[len - 1] == '\n') buffer[len - 1] = '\0';

    if (g_accum_out_count < CC_MAX_OUTPUT_LINES) {
        safe_copy(g_accum_out[g_accum_out_count], sizeof(g_accum_out[g_accum_out_count]), buffer);
        g_accum_out_count++;
    }
    return written;
}

void cc_trace_step(int line, const char *title, const char *detail, const char *hint) {
    cc_init();

    // Step-Limit Guard (Max 500 steps)
    if (g_step_count >= CC_MAX_STEPS - 1) {
        CC_Step *limit_step = &g_steps[g_step_count];
        memset(limit_step, 0, sizeof(CC_Step));
        limit_step->line = line;
        safe_copy(limit_step->title, sizeof(limit_step->title), "Step Limit Exceeded");
        safe_copy(limit_step->detail, sizeof(limit_step->detail), "Maximum execution limit of 500 steps reached. Halting trace to protect server resources.");
        safe_copy(limit_step->err, sizeof(limit_step->err), "Execution halted: 500 step maximum reached.");
        g_step_count++;
        cc_finalize_trace();
        exit(0);
    }

    CC_Step *s = &g_steps[g_step_count];
    memset(s, 0, sizeof(CC_Step));
    s->line = line;

    safe_copy(s->title, sizeof(s->title), title ? title : "Execute step");
    safe_copy(s->detail, sizeof(s->detail), detail ? detail : "");

    if (hint) {
        safe_copy(s->hint, sizeof(s->hint), hint);
    }

    if (g_current_active[0] != '\0') {
        safe_copy(s->active, sizeof(s->active), g_current_active);
    }

    // Capture frames (outermost main first)
    s->frame_count = g_frame_depth;
    for (int fi = 0; fi < g_frame_depth; fi++) {
        CC_Frame *df = &s->frames[fi];
        FrameInfo *sf = &g_frame_stack[fi];
        safe_copy(df->fn, sizeof(df->fn), sf->fn);
        df->var_count = sf->var_count;

        for (int vi = 0; vi < sf->var_count; vi++) {
            CC_Var *dv = &df->vars[vi];
            TrackedVar *sv = &sf->vars[vi];
            safe_copy(dv->name, sizeof(dv->name), sv->name);
            safe_copy(dv->type, sizeof(dv->type), sv->type);
            safe_copy(dv->addr, sizeof(dv->addr), sv->virt_addr);

            if (sv->type_kind == 2) {
                // Custom value override
                safe_copy(dv->value, sizeof(dv->value), sv->custom_val);
            } else if (!sv->real_addr) {
                strcpy(dv->value, "?");
            } else if (sv->type_kind == 0) {
                // Integer
                int val = *(const int*)sv->real_addr;
                snprintf(dv->value, sizeof(dv->value), "%d", val);
            } else if (sv->type_kind == 1) {
                // Pointer
                const void *p = *(void* const*)sv->real_addr;
                const char *virt = lookup_virt_addr(p);
                if (virt) {
                    safe_copy(dv->value, sizeof(dv->value), virt);
                } else if (!p) {
                    strcpy(dv->value, "NULL");
                } else {
                    snprintf(dv->value, sizeof(dv->value), "%p", p);
                }
            } else {
                strcpy(dv->value, "?");
            }
        }
    }

    // Capture heap nodes
    s->heap_count = 0;
    for (int hi = 0; hi < g_block_count && s->heap_count < CC_MAX_HEAP_NODES; hi++) {
        TrackedBlock *b = &g_blocks[hi];
        if (b->is_freed) continue;

        CC_HeapNode *dh = &s->heap[s->heap_count];
        safe_copy(dh->addr, sizeof(dh->addr), b->virt_addr);
        dh->size = b->size;
        dh->is_freed = 0;

        // Inspect linked-list node fields: struct { int data; struct Node *next; }
        if (b->size >= sizeof(int)) {
            int data_val = *(int*)b->real_ptr;
            snprintf(dh->data, sizeof(dh->data), "%d", data_val);
        } else {
            strcpy(dh->data, "?");
        }

        // Pointer offset for next field (offset 8 on 64-bit, offset 4 on 32-bit)
        size_t next_offset = sizeof(void*);
        if (b->size >= sizeof(int) + sizeof(void*)) {
            void *next_ptr = *(void**)((char*)b->real_ptr + next_offset);
            const char *next_virt = lookup_virt_addr(next_ptr);
            if (next_virt) {
                safe_copy(dh->next, sizeof(dh->next), next_virt);
            } else if (!next_ptr) {
                strcpy(dh->next, "NULL");
            } else {
                snprintf(dh->next, sizeof(dh->next), "%p", next_ptr);
            }
        } else {
            strcpy(dh->next, "NULL");
        }

        s->heap_count++;
    }

    // Capture stdout output accumulated so far
    s->out_count = g_accum_out_count;
    for (int oi = 0; oi < g_accum_out_count; oi++) {
        safe_copy(s->out[oi], sizeof(s->out[oi]), g_accum_out[oi]);
    }

    g_step_count++;
}

void cc_finalize_trace(void) {
    if (g_finalized) return;
    g_finalized = 1;

    // Serialize all recorded steps to stdout between delimiters
    json_serialize_trace(stdout, g_steps, g_step_count);
}
