#include <stdio.h>

int calls = 0;
char name[8] = "fact";

int fact(int n) {
    calls++;
    if (n <= 1) return 1;
    return n * fact(n - 1);
}

int main(void) {
    int r = fact(4);
    printf("%s(4) = %d after %d calls\n", name, r, calls);
    return 0;
}
