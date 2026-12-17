#include <stdio.h>

int main(void) {
    int n, total = 0;
    char name[16];
    scanf("%d", &n);
    for (int i = 0; i < n; i++) {
        int x;
        scanf("%d", &x);
        total += x;
    }
    scanf("%15s", name);
    printf("%s %d\n", name, total);
    return 0;
}
