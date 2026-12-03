#include <stdio.h>

int main(void) {
    int a[6] = {12, 7, 31, 4, 19, 8};
    int target = 4;
    int found = -1;
    for (int i = 0; i < 6; i++) {
        if (a[i] == target) {
            found = i;
            break;
        }
    }
    printf("found at %d\n", found);
    return 0;
}
