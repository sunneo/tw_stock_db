/* 整數計算：argv[1] 為十進位整數 n（可為負），做乘、除、模、移位、旋轉與位元運算。
 * 輸出三行：s=…（有號）、h=…（無號十六進位）、n 的平方（有號）。結束碼＝h 的低 8 位。 */
#include "nolibc.h"

static int parse_int(const char *s) {
  int neg = 0, v = 0;
  if (*s == '-') { neg = 1; s++; }
  while (*s >= '0' && *s <= '9') { v = v * 10 + (*s - '0'); s++; }
  return neg ? -v : v;
}

int main_body(int argc, char **argv) {
  int n = argc > 1 ? parse_int(argv[1]) : 10;
  int s = 0;
  unsigned h = 2166136261u;
  int i;
  for (i = 1; i <= n; i++) {
    int x = i * 2654435;                 /* imul */
    s += x / 7 - (x % 11);               /* idiv（有號除法與餘數） */
    s ^= s << 3;                         /* shl */
    s += s >> 5;                         /* sar */
    h = (h ^ (unsigned)i) * 16777619u;   /* mul */
    h = (h >> 13) | (h << 19);           /* shr／shl／or（旋轉） */
    s += (i & 7) << (i & 3);             /* 變動位移次數（cl） */
  }
  put_str("s=");
  put_int(s);
  put_str("h=");
  put_hex(h);
  put_str("sq=");
  put_int(n * n);
  return (int)(h & 0xff);
}
