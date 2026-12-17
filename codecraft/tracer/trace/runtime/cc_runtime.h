/*
 * CodeCraft tracing runtime.
 *
 * The instrumenter injects calls to these hooks into the student's program.
 * Every hook is an expression returning int so it can sit inside conditions
 * (`while ((__cc_step(7, CC_COND_LOOP), (cond)))`) without changing line numbers.
 */
#ifndef CC_RUNTIME_H
#define CC_RUNTIME_H

#include <stddef.h>
#include <stdio.h>

enum {
  CC_K_INT = 1, CC_K_UINT, CC_K_CHAR, CC_K_BOOL, CC_K_FLOAT, CC_K_DOUBLE,
  CC_K_PTR, CC_K_ARRAY, CC_K_STRUCT, CC_K_FNPTR, CC_K_UNKNOWN
};

/* Why a step fired. */
enum { CC_STMT = 0, CC_COND_IF = 1, CC_COND_LOOP = 2, CC_LOOP_INC = 3 };

typedef struct {
  const char *name;
  size_t offset;
  int type;
} cc_field;

typedef struct {
  const char *name;   /* C spelling, e.g. "struct Node *" */
  int kind;
  size_t size;
  int elem;           /* pointee / element type id, -1 if none */
  size_t len;         /* array length, 0 if unknown */
  const cc_field *fields;
  int nfields;
} cc_type;

/* Generated per program by the instrumenter. */
extern const cc_type __cc_types[];
extern const int __cc_ntypes;
void __cc_register_globals(void);

int __cc_step(int line, int kind);
int __cc_enter(const char *fn, int line);
void __cc_leave(int *token);
int __cc_scope_enter(void);
void __cc_scope_exit(int *mark);
int __cc_local(const char *name, void *addr, int type, int has_init);
int __cc_global(const char *name, void *addr, int type);
void __cc_checkpoint(const char *tag);
int __cc_read(const void *addr, size_t size, const char *label);
int __cc_bounds(const void *base, long long index, size_t elem, size_t extent, int slack, const char *label);
int __cc_deref(const void *ptr, int freed, const char *label);
void __cc_ret_value(int cls, const void *p, size_t size);

void *__cc_malloc(size_t n, int line);
void *__cc_calloc(size_t n, size_t m, int line);
void *__cc_realloc(void *p, size_t n, int line);
void __cc_free(void *p, int line);

/* stdin wrappers: pause the trace when the program needs input nobody has typed yet. */
int __cc_scanf(int line, const char *fmt, ...);
int __cc_getchar(int line);
int __cc_fgetc(FILE *stream, int line);
char *__cc_fgets(char *buffer, int size, FILE *stream, int line);

#endif
