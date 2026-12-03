#include <stdio.h>

#define V 5

int adj[V][V];
int visited[V];

void add_edge(int u, int v) {
    adj[u][v] = 1;
    adj[v][u] = 1;
}

void dfs(int u) {
    visited[u] = 1;
    printf("%d ", u);
    for (int v = 0; v < V; v++) {
        if (adj[u][v] && !visited[v]) dfs(v);
    }
}

int main(void) {
    add_edge(0, 1);
    add_edge(0, 2);
    add_edge(1, 3);
    add_edge(2, 4);
    dfs(0);
    printf("\n");
    return 0;
}
