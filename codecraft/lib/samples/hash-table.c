#include <stdio.h>
#include <stdlib.h>

#define BUCKETS 5

typedef struct Entry {
    int key;
    struct Entry *next;
} Entry;

Entry *table[BUCKETS];

void insert(int key) {
    int b = key % BUCKETS;
    Entry *e = malloc(sizeof(Entry));
    e->key = key;
    e->next = table[b];
    table[b] = e;
}

int contains(int key) {
    for (Entry *e = table[key % BUCKETS]; e != NULL; e = e->next) {
        if (e->key == key) return 1;
    }
    return 0;
}

int main(void) {
    int keys[6] = {12, 7, 22, 15, 3, 17};
    for (int i = 0; i < 6; i++) insert(keys[i]);
    printf("contains 22? %d\n", contains(22));
    return 0;
}
