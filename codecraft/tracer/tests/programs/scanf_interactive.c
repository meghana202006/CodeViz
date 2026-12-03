#include <stdio.h>

int main(void) {
    int n, total = 0;
    printf("How many numbers? ");
    scanf("%d", &n);
    for (int i = 0; i < n; i++) {
        int x;
        printf("Number %d: ", i + 1);
        scanf("%d", &x);
        total += x;
    }
    printf("Total = %d\n", total);
    return 0;
}
