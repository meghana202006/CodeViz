#include <stdio.h>

/* Move n disks from `from` to `to`: park n-1 on the spare peg, move the biggest, bring n-1 back. */
int hanoi(int n, char from, char to, char spare) {
    if (n == 0)
        return 0;
    int before = hanoi(n - 1, from, spare, to);
    printf("disk %d: %c -> %c\n", n, from, to);
    int after = hanoi(n - 1, spare, to, from);
    return before + 1 + after;
}

int main(void) {
    int moves = hanoi(3, 'A', 'C', 'B');
    printf("%d moves\n", moves);
    return 0;
}
