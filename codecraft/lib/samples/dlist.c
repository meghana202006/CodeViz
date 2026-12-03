#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int data;
    struct Node *prev;
    struct Node *next;
} Node;

Node *append(Node *head, int value) {
    Node *n = malloc(sizeof(Node));
    n->data = value;
    n->prev = NULL;
    n->next = NULL;
    if (head == NULL) return n;
    Node *tail = head;
    while (tail->next != NULL) tail = tail->next;
    tail->next = n;
    n->prev = tail;
    return head;
}

Node *remove_node(Node *head, Node *target) {
    if (target->prev) target->prev->next = target->next;
    else head = target->next;
    if (target->next) target->next->prev = target->prev;
    free(target);
    return head;
}

int main(void) {
    Node *head = NULL;
    head = append(head, 10);
    head = append(head, 20);
    head = append(head, 30);
    head = remove_node(head, head->next);
    for (Node *p = head; p != NULL; p = p->next) printf("%d ", p->data);
    printf("\n");
    return 0;
}
