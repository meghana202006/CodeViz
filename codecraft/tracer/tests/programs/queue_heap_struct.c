#include <stdio.h>
#include <stdlib.h>

typedef struct Queue { int front, rear, size; int *arr; } Queue;

Queue *create(int n) {
    Queue *q = (Queue *)malloc(sizeof(Queue));
    q->front = 0;
    q->rear = -1;
    q->size = n;
    q->arr = (int *)malloc(n * sizeof(int));
    return q;
}

void enqueue(Queue *q, int x) { q->arr[++q->rear] = x; }
int dequeue(Queue *q) { return q->arr[q->front++]; }

int main(void) {
    Queue *q = create(4);
    enqueue(q, 5);
    enqueue(q, 6);
    enqueue(q, 7);
    printf("%d\n", dequeue(q));
    return 0;
}
