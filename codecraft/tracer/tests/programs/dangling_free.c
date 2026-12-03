#include <stdlib.h>

int main(void) {
    int *p = malloc(3 * sizeof(int));
    p[0] = 7;
    p[1] = 8;
    p[2] = 9;
    int *q = p;
    free(p);
    p = NULL;
    free(q);
    return 0;
}
