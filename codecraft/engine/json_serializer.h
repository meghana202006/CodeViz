#ifndef JSON_SERIALIZER_H
#define JSON_SERIALIZER_H

#include <stdio.h>
#include <stddef.h>

#define CC_MAX_VARS 16
#define CC_MAX_FRAMES 8
#define CC_MAX_HEAP_NODES 64
#define CC_MAX_OUTPUT_LINES 64
#define CC_MAX_STEPS 500

typedef struct {
    char name[32];
    char type[32];
    char value[64];
    char addr[32];
} CC_Var;

typedef struct {
    char fn[32];
    int var_count;
    CC_Var vars[CC_MAX_VARS];
} CC_Frame;

typedef struct {
    char addr[32];
    char data[64];
    char next[32];
    size_t size;
    int is_freed;
} CC_HeapNode;

typedef struct {
    int line;
    char title[128];
    char detail[512];
    char hint[128];
    char active[32];
    char err[256];
    
    int frame_count;
    CC_Frame frames[CC_MAX_FRAMES];
    
    int heap_count;
    CC_HeapNode heap[CC_MAX_HEAP_NODES];
    
    int out_count;
    char out[CC_MAX_OUTPUT_LINES][128];
} CC_Step;

typedef struct {
    int line;
    char token[64];
    char severity[16]; // "error" | "warning"
    char message[256];
    char fix[128];
} CC_Diagnostic;

// Stream delimiter tags to prevent stdout corruption
#define CC_TRACE_START_TAG "__CODECRAFT_TRACE_START__"
#define CC_TRACE_END_TAG   "__CODECRAFT_TRACE_END__"

#ifdef __cplusplus
extern "C" {
#endif

void json_escape_string(char *dest, size_t dest_size, const char *src);
void json_serialize_trace(FILE *stream, const CC_Step *steps, int step_count);
void json_serialize_diagnostics(FILE *stream, const CC_Diagnostic *diags, int diag_count, const char *error_msg);

#ifdef __cplusplus
}
#endif

#endif // JSON_SERIALIZER_H
