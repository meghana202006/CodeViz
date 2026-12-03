#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int data;
    struct Node *next;
} Node;

int main(void) {
    Node *head = malloc(sizeof(Node));
    head->data = 1;
    head->next = NULL;
    printf("%d\n", head->data);
    printf("%d\n", head->next->data);
    return 0;
}
