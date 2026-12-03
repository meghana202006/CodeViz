#include <stdio.h>

int main(void) {
    int a[8] = {3, 8, 15, 21, 34, 42, 57, 70};
    int target = 42;
    int low = 0, high = 7, found = -1;
    while (low <= high) {
        int mid = (low + high) / 2;
        if (a[mid] == target) {
            found = mid;
            break;
        }
        if (a[mid] < target) low = mid + 1;
        else high = mid - 1;
    }
    printf("found %d at index %d\n", target, found);
    return 0;
}
