#include <stdio.h>

/* G2 樣本：dlopen 載入的共享函式庫。用 stdio（會回到客體的 libc.so）並回傳計算結果。 */
int plug_square(int x) {
  printf("plugin: square of %d\n", x);
  return x * x;
}
