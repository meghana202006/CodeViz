#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int data;
    struct Node *next;
} Node;

Node *push(Node *top, int value) {
    Node *n = malloc(sizeof(Node));
    n->data = value;
    n->next = top;
    return n;
}

Node *pop(Node *top, int *out) {
    Node *old = top;
    *out = old->data;
    top = old->next;
    free(old);
    return top;
}

int main(void) {
    Node *top = NULL;
    int value = 0;
    top = push(top, 10);
    top = push(top, 20);
    top = push(top, 30);
    top = pop(top, &value);
    printf("popped %d\n", value);
    top = push(top, 40);
    return 0;
}
