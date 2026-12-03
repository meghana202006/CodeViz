#ifndef COMPILER_WRAPPER_H
#define COMPILER_WRAPPER_H

#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include "json_serializer.h"

#define MAX_DIAGNOSTICS 32

typedef struct {
    bool success;
    int diagnostic_count;
    CC_Diagnostic diagnostics[MAX_DIAGNOSTICS];
    char raw_stderr[2048];
    char binary_path[260];
} CompilationResult;

#ifdef __cplusplus
extern "C" {
#endif

// Performs a strict syntax and semantic check via gcc -fsyntax-only
CompilationResult cc_check_syntax(const char *source_path);

// Parses GCC stderr output into structured line-number-specific diagnostics
int cc_parse_gcc_errors(const char *stderr_content, CC_Diagnostic *out_diags, int max_diags);

// Compiles the target C source with memory tracer and JSON serializer into an executable
CompilationResult cc_compile_binary(const char *source_path, const char *output_binary_path);

// Helper to provide automated quick-fix suggestions for common C mistakes
void cc_infer_fix(const char *message, const char *token, char *fix_buf, size_t fix_size);

#ifdef __cplusplus
}
#endif

#endif // COMPILER_WRAPPER_H
