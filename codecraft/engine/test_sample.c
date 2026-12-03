#include <stdio.h>
#include <stdlib.h>
#include "memory_tracer.h"

typedef struct Node {
    int data;
    struct Node *next;
} Node;

Node *push_front(Node *head, int value) {
    cc_enter_frame("push_front", __LINE__);
    cc_track_var("head", "Node *", &head, 1);
    cc_track_var("value", "int", &value, 0);

    Node *n = malloc(sizeof(Node));
    cc_track_var("n", "Node *", &n, 1);
    cc_trace_step(__LINE__, "Allocate a node", "malloc reserves 16 bytes on the heap and n points to it.", "n = allocated");

    n->data = value;
    cc_trace_step(__LINE__, "Store the value", "n->data is written through the pointer.", "stored");

    n->next = head;
    cc_trace_step(__LINE__, "Link to the old head", "n->next receives the old head pointer.", "linked");

    cc_trace_step(__LINE__, "Return the new node", "push_front hands the node address back to main.", "returns");
    cc_exit_frame(__LINE__);
    return n;
}

int main(void) {
    cc_init();
    cc_enter_frame("main", __LINE__);

    Node *head = NULL;
    cc_track_var("head", "Node *", &head, 1);
    cc_trace_step(__LINE__, "Start with an empty list", "head is set to NULL.", "head = NULL");

    for (int i = 1; i <= 3; i++) {
        cc_track_var("i", "int", &i, 0);
        cc_trace_step(__LINE__, "Begin the loop", "Loop step inserting items into the list.", "loop");
        head = push_front(head, i * 10);
        cc_trace_step(__LINE__, "Move head to the new node", "head now points at the newly allocated node.", "head moved");
    }

    printf("head = %d\n", head->data);
    cc_trace_step(__LINE__, "Print the first value", "printf writes head->data to stdout.", "printf");

    cc_exit_frame(__LINE__);
    return 0;
}
