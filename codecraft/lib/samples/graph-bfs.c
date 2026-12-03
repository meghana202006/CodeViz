#include <stdio.h>
#include <stdlib.h>

#define V 4

typedef struct Edge {
    int to;
    struct Edge *next;
} Edge;

Edge *adj[V];

void add_edge(int from, int to) {
    Edge *e = malloc(sizeof(Edge));
    e->to = to;
    e->next = adj[from];
    adj[from] = e;
}

int main(void) {
    add_edge(0, 1);
    add_edge(0, 2);
    add_edge(1, 3);
    add_edge(2, 3);
    int seen[V] = {0};
    int queue[V];
    int front = 0, rear = 0;
    queue[rear++] = 0;
    seen[0] = 1;
    while (front < rear) {
        int u = queue[front++];
        printf("%d ", u);
        for (Edge *e = adj[u]; e != NULL; e = e->next) {
            if (!seen[e->to]) {
                seen[e->to] = 1;
                queue[rear++] = e->to;
            }
        }
    }
    printf("\n");
    return 0;
}
