#include <stdio.h>

#define CAP 5

typedef struct {
    int items[CAP];
    int front;
    int rear;
    int count;
} Queue;

void enqueue(Queue *q, int value) {
    if (q->count == CAP) return;
    q->rear = (q->rear + 1) % CAP;
    q->items[q->rear] = value;
    q->count++;
}

int dequeue(Queue *q) {
    int value = q->items[q->front];
    q->items[q->front] = 0;
    q->front = (q->front + 1) % CAP;
    q->count--;
    return value;
}

int main(void) {
    Queue q = { {0}, 0, -1, 0 };
    enqueue(&q, 10);
    enqueue(&q, 20);
    enqueue(&q, 30);
    printf("dequeue -> %d\n", dequeue(&q));
    enqueue(&q, 40);
    enqueue(&q, 50);
    enqueue(&q, 60);
    printf("dequeue -> %d\n", dequeue(&q));
    return 0;
}
