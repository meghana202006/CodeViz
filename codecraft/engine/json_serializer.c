#include "json_serializer.h"
#include <string.h>

void json_escape_string(char *dest, size_t dest_size, const char *src) {
    if (!dest || dest_size == 0) return;
    if (!src) {
        dest[0] = '\0';
        return;
    }

    size_t d = 0;
    for (size_t s = 0; src[s] != '\0' && d + 4 < dest_size; s++) {
        unsigned char c = (unsigned char)src[s];
        switch (c) {
            case '"':
                dest[d++] = '\\'; dest[d++] = '"'; break;
            case '\\':
                dest[d++] = '\\'; dest[d++] = '\\'; break;
            case '\b':
                dest[d++] = '\\'; dest[d++] = 'b'; break;
            case '\f':
                dest[d++] = '\\'; dest[d++] = 'f'; break;
            case '\n':
                dest[d++] = '\\'; dest[d++] = 'n'; break;
            case '\r':
                dest[d++] = '\\'; dest[d++] = 'r'; break;
            case '\t':
                dest[d++] = '\\'; dest[d++] = 't'; break;
            default:
                if (c < 32) {
                    d += snprintf(dest + d, dest_size - d, "\\u%04x", c);
                } else {
                    dest[d++] = (char)c;
                }
                break;
        }
    }
    dest[d] = '\0';
}

void json_serialize_trace(FILE *stream, const CC_Step *steps, int step_count) {
    char esc_buf[1024];

    // Delimited wrapper to protect against any stray stdout logs
    fprintf(stream, "%s\n", CC_TRACE_START_TAG);
    fprintf(stream, "[\n");

    for (int i = 0; i < step_count; i++) {
        const CC_Step *s = &steps[i];
        fprintf(stream, "  {\n");
        fprintf(stream, "    \"line\": %d,\n", s->line);

        json_escape_string(esc_buf, sizeof(esc_buf), s->title);
        fprintf(stream, "    \"title\": \"%s\",\n", esc_buf);

        json_escape_string(esc_buf, sizeof(esc_buf), s->detail);
        fprintf(stream, "    \"detail\": \"%s\",\n", esc_buf);

        // Frames array
        fprintf(stream, "    \"frames\": [\n");
        for (int fi = 0; fi < s->frame_count; fi++) {
            const CC_Frame *f = &s->frames[fi];
            json_escape_string(esc_buf, sizeof(esc_buf), f->fn);
            fprintf(stream, "      {\n");
            fprintf(stream, "        \"fn\": \"%s\",\n", esc_buf);
            fprintf(stream, "        \"vars\": [\n");

            for (int vi = 0; vi < f->var_count; vi++) {
                const CC_Var *v = &f->vars[vi];
                char name_esc[64], type_esc[64], val_esc[128], addr_esc[64];
                json_escape_string(name_esc, sizeof(name_esc), v->name);
                json_escape_string(type_esc, sizeof(type_esc), v->type);
                json_escape_string(val_esc, sizeof(val_esc), v->value);
                json_escape_string(addr_esc, sizeof(addr_esc), v->addr);

                fprintf(stream, "          {\"name\": \"%s\", \"type\": \"%s\", \"value\": \"%s\", \"addr\": \"%s\"}%s\n",
                        name_esc, type_esc, val_esc, addr_esc, (vi + 1 < f->var_count) ? "," : "");
            }
            fprintf(stream, "        ]\n");
            fprintf(stream, "      }%s\n", (fi + 1 < s->frame_count) ? "," : "");
        }
        fprintf(stream, "    ],\n");

        // Heap array
        fprintf(stream, "    \"heap\": [\n");
        int heap_written = 0;
        for (int hi = 0; hi < s->heap_count; hi++) {
            const CC_HeapNode *h = &s->heap[hi];
            if (h->is_freed) continue; // Only serialize active heap blocks

            char addr_esc[64], data_esc[128], next_esc[64];
            json_escape_string(addr_esc, sizeof(addr_esc), h->addr);
            json_escape_string(data_esc, sizeof(data_esc), h->data);
            json_escape_string(next_esc, sizeof(next_esc), h->next);

            if (heap_written > 0) fprintf(stream, ",\n");
            fprintf(stream, "      {\"addr\": \"%s\", \"data\": \"%s\", \"next\": \"%s\"}",
                    addr_esc, data_esc, next_esc);
            heap_written++;
        }
        if (heap_written > 0) fprintf(stream, "\n");
        fprintf(stream, "    ],\n");

        // Stdout array
        fprintf(stream, "    \"out\": [\n");
        for (int oi = 0; oi < s->out_count; oi++) {
            json_escape_string(esc_buf, sizeof(esc_buf), s->out[oi]);
            fprintf(stream, "      \"%s\"%s\n", esc_buf, (oi + 1 < s->out_count) ? "," : "");
        }
        fprintf(stream, "    ]");

        // Optional fields: active, hint, err
        if (s->active[0] != '\0') {
            json_escape_string(esc_buf, sizeof(esc_buf), s->active);
            fprintf(stream, ",\n    \"active\": \"%s\"", esc_buf);
        }
        if (s->hint[0] != '\0') {
            json_escape_string(esc_buf, sizeof(esc_buf), s->hint);
            fprintf(stream, ",\n    \"hint\": \"%s\"", esc_buf);
        }
        if (s->err[0] != '\0') {
            json_escape_string(esc_buf, sizeof(esc_buf), s->err);
            fprintf(stream, ",\n    \"err\": \"%s\"", esc_buf);
        }

        fprintf(stream, "\n  }%s\n", (i + 1 < step_count) ? "," : "");
    }

    fprintf(stream, "]\n");
    fprintf(stream, "%s\n", CC_TRACE_END_TAG);
    fflush(stream);
}

void json_serialize_diagnostics(FILE *stream, const CC_Diagnostic *diags, int diag_count, const char *error_msg) {
    char esc_buf[1024];
    json_escape_string(esc_buf, sizeof(esc_buf), error_msg ? error_msg : "Compilation failed");

    fprintf(stream, "%s\n", CC_TRACE_START_TAG);
    fprintf(stream, "{\n");
    fprintf(stream, "  \"success\": false,\n");
    fprintf(stream, "  \"error\": \"%s\",\n", esc_buf);
    fprintf(stream, "  \"diagnostics\": [\n");

    for (int i = 0; i < diag_count; i++) {
        const CC_Diagnostic *d = &diags[i];
        char tok_esc[128], sev_esc[32], msg_esc[512], fix_esc[256];
        json_escape_string(tok_esc, sizeof(tok_esc), d->token);
        json_escape_string(sev_esc, sizeof(sev_esc), d->severity);
        json_escape_string(msg_esc, sizeof(msg_esc), d->message);
        json_escape_string(fix_esc, sizeof(fix_esc), d->fix);

        fprintf(stream, "    {\n");
        fprintf(stream, "      \"line\": %d,\n", d->line);
        fprintf(stream, "      \"token\": \"%s\",\n", tok_esc);
        fprintf(stream, "      \"severity\": \"%s\",\n", sev_esc);
        fprintf(stream, "      \"message\": \"%s\"", msg_esc);
        if (d->fix[0] != '\0') {
            fprintf(stream, ",\n      \"fix\": \"%s\"\n", fix_esc);
        } else {
            fprintf(stream, "\n");
        }
        fprintf(stream, "    }%s\n", (i + 1 < diag_count) ? "," : "");
    }

    fprintf(stream, "  ]\n");
    fprintf(stream, "}\n");
    fprintf(stream, "%s\n", CC_TRACE_END_TAG);
    fflush(stream);
}
