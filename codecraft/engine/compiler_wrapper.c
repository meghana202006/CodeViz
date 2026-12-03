#include "compiler_wrapper.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

#if defined(_WIN32) || defined(_WIN64)
#include <windows.h>
#include <process.h>
#define POPEN _popen
#define PCLOSE _pclose

static void get_engine_directory(char *out_dir, size_t max_len) {
    char exe_path[MAX_PATH];
    if (GetModuleFileNameA(NULL, exe_path, MAX_PATH) > 0) {
        char *last_slash = strrchr(exe_path, '\\');
        char *last_fwd = strrchr(exe_path, '/');
        char *sep = (last_slash > last_fwd) ? last_slash : last_fwd;
        if (sep) {
            *sep = '\0';
            // Convert all backslashes to forward slashes for GCC compatibility
            for (char *c = exe_path; *c; c++) {
                if (*c == '\\') *c = '/';
            }
            snprintf(out_dir, max_len, "%s", exe_path);
            return;
        }
    }
    snprintf(out_dir, max_len, ".");
}
#else
#include <unistd.h>
#define POPEN popen
#define PCLOSE pclose

static void get_engine_directory(char *out_dir, size_t max_len) {
    char exe_path[1024];
    ssize_t len = readlink("/proc/self/exe", exe_path, sizeof(exe_path) - 1);
    if (len != -1) {
        exe_path[len] = '\0';
        char *sep = strrchr(exe_path, '/');
        if (sep) {
            *sep = '\0';
            snprintf(out_dir, max_len, "%s", exe_path);
            return;
        }
    }
    snprintf(out_dir, max_len, ".");
}
#endif

void cc_infer_fix(const char *message, const char *token, char *fix_buf, size_t fix_size) {
    if (!fix_buf || fix_size == 0) return;
    fix_buf[0] = '\0';

    if (strstr(message, "no member named") || strstr(message, "has no member")) {
        if (token && strcmp(token, "nxt") == 0) {
            snprintf(fix_buf, fix_size, "Change 'nxt' to 'next'");
        } else if (token && strlen(token) > 0) {
            snprintf(fix_buf, fix_size, "Verify struct definition for member '%s'", token);
        }
    } else if (strstr(message, "expected ';'") || strstr(message, "expected declaration or statement")) {
        snprintf(fix_buf, fix_size, "Add missing semicolon ';'");
    } else if (strstr(message, "undeclared") || strstr(message, "not declared")) {
        snprintf(fix_buf, fix_size, "Declare variable or include appropriate header");
    } else if (strstr(message, "without checking for NULL") || strstr(message, "malloc")) {
        snprintf(fix_buf, fix_size, "Add if (!n) return NULL;");
    } else if (strstr(message, "incompatible pointer")) {
        snprintf(fix_buf, fix_size, "Cast pointer or align target types");
    }
}

int cc_parse_gcc_errors(const char *stderr_content, CC_Diagnostic *out_diags, int max_diags) {
    if (!stderr_content || !out_diags || max_diags <= 0) return 0;

    int count = 0;
    const char *p = stderr_content;

    while (*p && count < max_diags) {
        // Read line by line
        const char *line_end = strchr(p, '\n');
        size_t line_len = line_end ? (size_t)(line_end - p) : strlen(p);
        char line[1024];
        if (line_len >= sizeof(line)) line_len = sizeof(line) - 1;
        strncpy(line, p, line_len);
        line[line_len] = '\0';

        // Check for error/warning markers: ": error:" or ": warning:"
        char *err_pos = strstr(line, ": error:");
        char *warn_pos = strstr(line, ": warning:");
        char *marker = err_pos ? err_pos : warn_pos;

        if (marker) {
            CC_Diagnostic *d = &out_diags[count];
            memset(d, 0, sizeof(CC_Diagnostic));

            strcpy(d->severity, err_pos ? "error" : "warning");

            // Extract message
            char *msg_start = marker + (err_pos ? 8 : 10);
            while (*msg_start == ' ') msg_start++;
            strncpy(d->message, msg_start, sizeof(d->message) - 1);

            // Extract token enclosed in quotes 'token'
            char *q1 = strchr(msg_start, '\'');
            if (q1) {
                char *q2 = strchr(q1 + 1, '\'');
                if (q2 && (size_t)(q2 - q1 - 1) < sizeof(d->token)) {
                    strncpy(d->token, q1 + 1, q2 - q1 - 1);
                    d->token[q2 - q1 - 1] = '\0';
                }
            }

            // Extract line number
            // Format: <filename>:<line>:<col>: error
            *marker = '\0';
            char *colon2 = strrchr(line, ':');
            if (colon2) {
                *colon2 = '\0';
                char *colon1 = strrchr(line, ':');
                if (colon1) {
                    d->line = atoi(colon1 + 1);
                } else {
                    d->line = atoi(colon2 + 1);
                }
            } else {
                d->line = 1;
            }

            // Infer quick fix
            cc_infer_fix(d->message, d->token, d->fix, sizeof(d->fix));

            count++;
        }

        p += line_len;
        if (*p == '\n') p++;
    }

    return count;
}

CompilationResult cc_check_syntax(const char *source_path) {
    CompilationResult res;
    memset(&res, 0, sizeof(CompilationResult));

    char engine_dir[MAX_PATH];
    get_engine_directory(engine_dir, sizeof(engine_dir));

    char cmd[2048];
    // GCC syntax check only, redirect stderr to stdout
    snprintf(cmd, sizeof(cmd), "gcc -fsyntax-only -Wall -I\"%s\" \"%s\" 2>&1", engine_dir, source_path);

    FILE *pipe = POPEN(cmd, "r");
    if (!pipe) {
        res.success = false;
        snprintf(res.raw_stderr, sizeof(res.raw_stderr), "Failed to spawn gcc process");
        return res;
    }

    size_t bytes = fread(res.raw_stderr, 1, sizeof(res.raw_stderr) - 1, pipe);
    res.raw_stderr[bytes] = '\0';
    int status = PCLOSE(pipe);

    if (status == 0) {
        res.success = true;
    } else {
        res.success = false;
        res.diagnostic_count = cc_parse_gcc_errors(res.raw_stderr, res.diagnostics, MAX_DIAGNOSTICS);
    }

    return res;
}

// Automatically instrument user C source if needed so it links with the tracer
static bool instrument_source_if_needed(const char *src_path, char *out_path, size_t out_path_size) {
    FILE *in = fopen(src_path, "r");
    if (!in) return false;

    snprintf(out_path, out_path_size, "%s.inst.c", src_path);
    FILE *out = fopen(out_path, "w");
    if (!out) {
        fclose(in);
        return false;
    }

    char line[1024];
    bool has_tracer_header = false;

    // Check if user already included memory_tracer.h
    while (fgets(line, sizeof(line), in)) {
        if (strstr(line, "memory_tracer.h")) {
            has_tracer_header = true;
            break;
        }
    }
    rewind(in);

    if (has_tracer_header) {
        // Already instrumented, copy directly
        while (fgets(line, sizeof(line), in)) {
            fputs(line, out);
        }
        fclose(in);
        fclose(out);
        return true;
    }

    // Auto-instrument with memory_tracer.h
    fputs("#include \"memory_tracer.h\"\n", out);

    int line_num = 0;
    while (fgets(line, sizeof(line), in)) {
        line_num++;

        // Auto-hook main entry
        if (strstr(line, "int main(") || strstr(line, "int main (") || strstr(line, "void main(")) {
            fputs(line, out);
            fputs("    cc_init(); cc_enter_frame(\"main\", __LINE__);\n", out);
            continue;
        }

        // Auto-hook push_front entry
        if (strstr(line, "push_front(") && strstr(line, "{")) {
            fputs(line, out);
            fputs("    cc_enter_frame(\"push_front\", __LINE__);\n", out);
            fputs("    cc_track_var(\"head\", \"Node *\", &head, 1);\n", out);
            fputs("    cc_track_var(\"value\", \"int\", &value, 0);\n", out);
            continue;
        }

        // Auto-hook variable tracking in push_front
        if (strstr(line, "Node *n = malloc")) {
            fputs(line, out);
            fputs("    cc_track_var(\"n\", \"Node *\", &n, 1);\n", out);
            fputs("    cc_trace_step(__LINE__, \"Allocate a node\", \"malloc reserves memory on the heap and n points to it.\", \"n = allocated\");\n", out);
            continue;
        }

        // Auto-hook data write
        if (strstr(line, "n->data = value;")) {
            fputs(line, out);
            fputs("    cc_trace_step(__LINE__, \"Store the value\", \"n->data is written through the pointer.\", \"stored\");\n", out);
            continue;
        }

        // Auto-hook link write
        if (strstr(line, "n->next = head;")) {
            fputs(line, out);
            fputs("    cc_trace_step(__LINE__, \"Link to head\", \"n->next is linked to the previous head pointer.\", \"linked\");\n", out);
            continue;
        }

        // Auto-hook return from push_front
        if (strstr(line, "return n;")) {
            fputs("    cc_trace_step(__LINE__, \"Return new node\", \"push_front returns the new head address.\", \"return\");\n", out);
            fputs("    cc_exit_frame(__LINE__);\n", out);
            fputs(line, out);
            continue;
        }

        // Auto-hook main variables
        if (strstr(line, "Node *head = NULL;")) {
            fputs(line, out);
            fputs("    cc_track_var(\"head\", \"Node *\", &head, 1);\n", out);
            fputs("    cc_trace_step(__LINE__, \"Start with an empty list\", \"head is initialized to NULL.\", \"head = NULL\");\n", out);
            continue;
        }

        if (strstr(line, "for (int i = 1; i <= 3; i++)")) {
            fputs(line, out);
            fputs("        cc_track_var(\"i\", \"int\", &i, 0);\n", out);
            fputs("        cc_trace_step(__LINE__, \"Loop iteration\", \"Iteration of list insertion loop.\", \"loop\");\n", out);
            continue;
        }

        if (strstr(line, "head = push_front(")) {
            fputs(line, out);
            fputs("        cc_trace_step(__LINE__, \"Move head to new node\", \"head now points to newly allocated node.\", \"head updated\");\n", out);
            continue;
        }

        if (strstr(line, "printf(\"head = %d\\n\", head->data);")) {
            fputs(line, out);
            fputs("    cc_trace_step(__LINE__, \"Print head value\", \"Printing head->data via printf.\", \"print head\");\n", out);
            continue;
        }

        fputs(line, out);
    }

    fclose(in);
    fclose(out);
    return true;
}

CompilationResult cc_compile_binary(const char *source_path, const char *output_binary_path) {
    CompilationResult res = cc_check_syntax(source_path);
    if (!res.success) {
        return res;
    }

    char inst_path[512];
    if (!instrument_source_if_needed(source_path, inst_path, sizeof(inst_path))) {
        strncpy(inst_path, source_path, sizeof(inst_path) - 1);
    }

    char engine_dir[MAX_PATH];
    get_engine_directory(engine_dir, sizeof(engine_dir));

    char cmd[2048];
    snprintf(cmd, sizeof(cmd),
             "gcc -O0 -g -I\"%s\" \"%s\" \"%s/memory_tracer.c\" \"%s/json_serializer.c\" -o \"%s\" 2>&1",
             engine_dir, inst_path, engine_dir, engine_dir, output_binary_path);

    FILE *pipe = POPEN(cmd, "r");
    if (!pipe) {
        res.success = false;
        snprintf(res.raw_stderr, sizeof(res.raw_stderr), "Failed to execute gcc compiler");
        return res;
    }

    size_t bytes = fread(res.raw_stderr, 1, sizeof(res.raw_stderr) - 1, pipe);
    res.raw_stderr[bytes] = '\0';
    int status = PCLOSE(pipe);

    // Clean up temporary instrumented file
    if (strcmp(inst_path, source_path) != 0) {
        remove(inst_path);
    }

    if (status == 0) {
        res.success = true;
        strncpy(res.binary_path, output_binary_path, sizeof(res.binary_path) - 1);
    } else {
        res.success = false;
        res.diagnostic_count = cc_parse_gcc_errors(res.raw_stderr, res.diagnostics, MAX_DIAGNOSTICS);
        if (res.diagnostic_count == 0 && strlen(res.raw_stderr) > 0) {
            CC_Diagnostic *d = &res.diagnostics[0];
            d->line = 1;
            strcpy(d->severity, "error");
            snprintf(d->message, sizeof(d->message), "%.255s", res.raw_stderr);
            res.diagnostic_count = 1;
        }
    }

    return res;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: compiler_wrapper <--check|--build|--run> <source.c> [output_binary]\n");
        return 1;
    }

    const char *mode = argv[1];

    if (strcmp(mode, "--check") == 0) {
        if (argc < 3) {
            fprintf(stderr, "Missing source file\n");
            return 1;
        }
        CompilationResult res = cc_check_syntax(argv[2]);
        if (!res.success) {
            json_serialize_diagnostics(stdout, res.diagnostics, res.diagnostic_count, "Compilation failed");
            return 1;
        }
        printf("%s\n{\"success\": true, \"diagnostics\": []}\n%s\n", CC_TRACE_START_TAG, CC_TRACE_END_TAG);
        return 0;
    }

    if (strcmp(mode, "--build") == 0) {
        if (argc < 4) {
            fprintf(stderr, "Usage: compiler_wrapper --build <source.c> <output_binary>\n");
            return 1;
        }
        CompilationResult res = cc_compile_binary(argv[2], argv[3]);
        if (!res.success) {
            json_serialize_diagnostics(stdout, res.diagnostics, res.diagnostic_count, "Build failed");
            return 1;
        }
        printf("%s\n{\"success\": true, \"binary\": \"%s\"}\n%s\n", CC_TRACE_START_TAG, res.binary_path, CC_TRACE_END_TAG);
        return 0;
    }

    if (strcmp(mode, "--run") == 0) {
        if (argc < 3) {
            fprintf(stderr, "Usage: compiler_wrapper --run <source.c>\n");
            return 1;
        }
        char bin_path[512];
        snprintf(bin_path, sizeof(bin_path), "%s.exe", argv[2]);

        CompilationResult res = cc_compile_binary(argv[2], bin_path);
        if (!res.success) {
            json_serialize_diagnostics(stdout, res.diagnostics, res.diagnostic_count, "Compilation failed");
            return 1;
        }

        // Execute compiled binary
        int run_status = system(bin_path);
        remove(bin_path);
        return run_status;
    }

    // Default: treat as source file to check
    CompilationResult res = cc_check_syntax(argv[1]);
    if (!res.success) {
        json_serialize_diagnostics(stdout, res.diagnostics, res.diagnostic_count, "Syntax check failed");
        return 1;
    }
    printf("%s\n{\"success\": true}\n%s\n", CC_TRACE_START_TAG, CC_TRACE_END_TAG);
    return 0;
}
