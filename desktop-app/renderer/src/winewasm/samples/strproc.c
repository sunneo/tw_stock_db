/* 字串處理：從 stdin 讀入全部文字（最多 4096 位元組），輸出：
 *   1. 把小寫字母改成大寫後的全文
 *   2. 一行 lines=… words=… chars=…（wc 式統計）
 *   3. 每行反過來印（每行之間的換行保留）
 * 結束碼＝行數（最多 255）。 */
#include "nolibc.h"

static char text[4096];
static char out[4096 + 64];

static int is_space(char c) { return c == ' ' || c == '\n' || c == '\t'; }

int main_body(int argc, char **argv) {
  int n, i, lines = 0, words = 0, in_word = 0, start = 0, o = 0;
  (void)argc; (void)argv;
  n = read_all(text, sizeof text);
  for (i = 0; i < n; i++) {
    char c = text[i];
    if (c >= 'a' && c <= 'z') text[i] = (char)(c - 32);
    if (c == '\n') lines++;
    if (is_space(c)) in_word = 0;
    else if (!in_word) { in_word = 1; words++; }
  }
  sys_write(1, text, n);
  /* 第二行：統計 */
  {
    char tmp[64];
    int k = 0;
    const char *lab1 = "lines=";
    const char *lab2 = " words=";
    const char *lab3 = " chars=";
    int lv[3] = { lines, words, n };
    const char *labs[3] = { lab1, lab2, lab3 };
    int j;
    for (j = 0; j < 3; j++) {
      int v = lv[j];
      int d[12], nd = 0;
      const char *p = labs[j];
      while (*p) tmp[k++] = *p++;
      do { d[nd++] = v % 10; v /= 10; } while (v);
      while (nd) tmp[k++] = (char)('0' + d[--nd]);
    }
    tmp[k++] = '\n';
    sys_write(1, tmp, k);
  }
  /* 逐行反向輸出 */
  start = 0;
  for (i = 0; i <= n; i++) {
    if (i == n || text[i] == '\n') {
      int e = i;
      int k;
      for (k = e - 1; k >= start; k--) out[o++] = text[k];
      if (i < n) out[o++] = '\n';
      start = i + 1;
    }
  }
  sys_write(1, out, o);
  return lines > 255 ? 255 : lines;
}
