/* G4 樣本：最小的 ET_DYN（PIE）動態程式。用來查 linux_abi 載入 ET_DYN 主程式的問題。
 * 含指標表（R_386_RELATIVE 重定位）與全域變數的讀寫，結束碼 3。
 * 編譯見 build.sh；WSL 原生輸出即為基準（expected/pie_hello.out）。 */
#include <stdio.h>

static const char *names[] = { "alpha", "beta", "gamma" };   /* 指標表：需要重定位 */
int counter = 5;

int main(int argc, char **argv) {
  int *p = &counter;
  (void)argv;
  printf("pie ok argc=%d\n", argc);
  for (int i = 0; i < 3; i++) printf("%d %s\n", i, names[i]);
  *p += 2;
  printf("counter=%d\n", counter);
  return 3;
}
