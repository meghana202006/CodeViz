#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int data;
    struct Node *next;
} Node;

int main(void) {
    int total;
    int count = 0, copy = count;
    Node *n = malloc(sizeof(Node));
    n->next = NULL;
    for (int i = 0; i < 3; i++) {
        total += i;
    }
    int v = n->data;
    total = 5;
    if (total > 2 && count == 0) {
        printf("%d %d %d\n", total, v, copy);
    }
    free(n);
    int after = n->next == NULL;
    return after;
}
