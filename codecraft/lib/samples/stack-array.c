#include <stdio.h>

#define CAP 6

typedef struct {
    int items[CAP];
    int top;
} Stack;

void push(Stack *s, int value) {
    if (s->top == CAP - 1) {
        printf("overflow\n");
        return;
    }
    s->top = s->top + 1;
    s->items[s->top] = value;
}

int pop(Stack *s) {
    int value = s->items[s->top];
    s->top = s->top - 1;
    return value;
}

int main(void) {
    Stack s = { {0}, -1 };
    push(&s, 10);
    push(&s, 20);
    push(&s, 30);
    printf("pop -> %d\n", pop(&s));
    push(&s, 40);
    push(&s, 50);
    printf("pop -> %d\n", pop(&s));
    printf("pop -> %d\n", pop(&s));
    return 0;
}
