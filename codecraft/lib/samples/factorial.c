#include <stdio.h>

/* One call per level: the stack grows down to the base case, then the products come back up. */
int factorial(int n) {
    if (n == 0)
        return 1;
    int smaller = factorial(n - 1);
    return n * smaller;
}

int main(void) {
    int result = factorial(5);
    printf("5! = %d\n", result);
    return 0;
}
