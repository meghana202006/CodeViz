#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int data;
    struct Node *next;
} Node;

Node *make(int value, Node *next) {
    Node *n = malloc(sizeof(Node));
    n->data = value;
    n->next = next;
    return n;
}

int main(void) {
    Node *head = make(10, make(20, make(30, NULL)));
    Node *prev = NULL;
    Node *curr = head;
    while (curr != NULL) {
        Node *next = curr->next;
        curr->next = prev;
        prev = curr;
        curr = next;
    }
    head = prev;
    for (Node *p = head; p != NULL; p = p->next)
        printf("%d ", p->data);
    printf("\n");
    return 0;
}
