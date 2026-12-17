#include <stdio.h>
#include <stdlib.h>

typedef struct Node { int key; struct Node *left, *right; } Node;
typedef struct Heap { int size; int capacity; Node **array; } Heap;
typedef struct Bag { int items[6]; int count; } Bag;

Node *make(int key) {
    Node *n = malloc(sizeof(Node));
    n->key = key;
    n->left = n->right = NULL;
    return n;
}

int main(void) {
    Heap *h = malloc(sizeof(Heap));
    h->size = 0;
    h->capacity = 5;
    h->array = malloc(5 * sizeof(Node *));
    h->array[h->size++] = make(4);
    h->array[h->size++] = make(7);
    h->array[h->size++] = make(9);
    h->size--;
    Bag bag;
    bag.count = 0;
    bag.items[bag.count++] = 3;
    bag.items[bag.count++] = 8;
    printf("%d %d\n", h->size, bag.count);
    return 0;
}
