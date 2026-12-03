#ifndef MEMORY_TRACER_H
#define MEMORY_TRACER_H

#include <stdio.h>
#include <stdlib.h>
#include <stddef.h>
#include <stdint.h>
#include <stdarg.h>
#include <string.h>
#include "json_serializer.h"

#ifdef __cplusplus
extern "C" {
#endif

// System initialization
void cc_init(void);

// Execution Frame Stack
void cc_enter_frame(const char *fn, int line);
void cc_exit_frame(int line);

// Live Stack Variable Registration
// 'type_kind': 0 = int, 1 = pointer, 2 = custom string
void cc_track_var(const char *name, const char *type, const void *addr, int type_kind);
void cc_set_var_value(const char *name, const char *value_str);

// Memory Interception & Heap Allocation Registry
void* cc_malloc(size_t size, int line, const char *tag);
void* cc_calloc(size_t num, size_t size, int line);
void* cc_realloc(void *ptr, size_t new_size, int line);
void  cc_free(void *ptr, int line);

// Execution Step Snapshots & Safeguards
void cc_trace_step(int line, const char *title, const char *detail, const char *hint);
void cc_set_active(const char *addr);
void cc_report_error(int line, const char *msg);

// Stdout Isolation: captures prints to step->out instead of raw stdout
int cc_printf(const char *format, ...);

// Trace Finalization (also registered with atexit)
void cc_finalize_trace(void);

// Macros to transparently intercept standard C calls
#ifndef CC_NO_OVERRIDES
  #define malloc(sz) cc_malloc((sz), __LINE__, #sz)
  #define calloc(n, sz) cc_calloc((n), (sz), __LINE__)
  #define realloc(ptr, sz) cc_realloc((ptr), (sz), __LINE__)
  #define free(ptr) cc_free((ptr), __LINE__)
  #define printf(...) cc_printf(__VA_ARGS__)
#endif

#ifdef __cplusplus
}
#endif

#endif // MEMORY_TRACER_H
