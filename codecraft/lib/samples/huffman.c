#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    char data;
    int freq;
    struct Node *left, *right;
} Node;

typedef struct MinHeap {
    int size;
    int capacity;
    Node **array;
} MinHeap;

Node *createNode(char data, int freq) {
    Node *temp = malloc(sizeof(Node));
    temp->left = temp->right = NULL;
    temp->data = data;
    temp->freq = freq;
    return temp;
}

MinHeap *createMinHeap(int capacity) {
    MinHeap *mh = malloc(sizeof(MinHeap));
    mh->size = 0;
    mh->capacity = capacity;
    mh->array = malloc(capacity * sizeof(Node *));
    return mh;
}

void swap(Node **a, Node **b) { Node *t = *a; *a = *b; *b = t; }

void heapify(MinHeap *mh, int i) {
    int s = i, l = 2 * i + 1, r = 2 * i + 2;
    if (l < mh->size && mh->array[l]->freq < mh->array[s]->freq) s = l;
    if (r < mh->size && mh->array[r]->freq < mh->array[s]->freq) s = r;
    if (s != i) { swap(&mh->array[s], &mh->array[i]); heapify(mh, s); }
}

Node *extractMin(MinHeap *mh) {
    Node *temp = mh->array[0];
    mh->array[0] = mh->array[mh->size - 1];
    mh->size--;
    heapify(mh, 0);
    return temp;
}

void insertMinHeap(MinHeap *mh, Node *n) {
    int i = mh->size++;
    while (i && n->freq < mh->array[(i - 1) / 2]->freq) {
        mh->array[i] = mh->array[(i - 1) / 2];
        i = (i - 1) / 2;
    }
    mh->array[i] = n;
}

int main(void) {
    char data[] = {'a', 'b', 'c', 'd'};
    int freq[] = {5, 9, 12, 13};
    int n = 4;
    MinHeap *mh = createMinHeap(8);
    for (int i = 0; i < n; i++) insertMinHeap(mh, createNode(data[i], freq[i]));
    while (mh->size != 1) {
        Node *left = extractMin(mh);
        Node *right = extractMin(mh);
        Node *top = createNode('$', left->freq + right->freq);
        top->left = left;
        top->right = right;
        insertMinHeap(mh, top);
    }
    Node *root = extractMin(mh);
    printf("root freq = %d\n", root->freq);
    return 0;
}
