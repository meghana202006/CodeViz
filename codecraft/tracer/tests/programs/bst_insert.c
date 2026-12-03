#include <stdlib.h>

typedef struct Node {
    int data;
    struct Node *left, *right;
} Node;

Node *insert(Node *root, int value) {
    if (root == NULL) {
        Node *n = malloc(sizeof(Node));
        n->data = value;
        n->left = n->right = NULL;
        return n;
    }
    if (value < root->data) root->left = insert(root->left, value);
    else root->right = insert(root->right, value);
    return root;
}

int main(void) {
    Node *root = NULL;
    int keys[5] = {50, 30, 70, 20, 40};
    for (int i = 0; i < 5; i++)
        root = insert(root, keys[i]);
    return 0;
}
