#include <stdio.h>

/* Each call splits into two smaller calls until it reaches a base case. */
int fib(int n) {
    if (n <= 1)
        return n;
    int a = fib(n - 1);
    int b = fib(n - 2);
    return a + b;
}

int main(void) {
    int result = fib(4);
    printf("fib(4) = %d\n", result);
    return 0;
}
