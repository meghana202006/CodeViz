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
    Node *head = make(10, make(20, make(30, make(40, NULL))));
    Node *prev = head;
    Node *curr = head->next;
    while (curr != NULL && curr->data != 30) {
        prev = curr;
        curr = curr->next;
    }
    prev->next = curr->next;
    free(curr);
    curr = NULL;
    for (Node *p = head; p != NULL; p = p->next)
        printf("%d ", p->data);
    printf("\n");
    return 0;
}
