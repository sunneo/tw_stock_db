/* mmapfill：mmap2 一段匿名記憶體（argv[1] 位元組），先檢查初始全為 0，再用 LCG 填入，
 * 加權總和（每位元組乘上 i+1），然後 munmap。結束碼＝總和的低 7 位元。 */
#include "nolibc.h"

#define SYS_mmap2 192
#define SYS_munmap 91
#define PROT_RW 3
#define MAP_PRIVATE_ANON 0x22   /* MAP_PRIVATE(0x02) | MAP_ANONYMOUS(0x20) */

static void err_str(const char *s) { sys_write(2, s, slen(s)); }

/* mmap2(0, len, PROT_RW, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0)。offset 固定為 0，所以 ebp 只需清零並在結束前恢復。 */
static int sys_mmap2_anon(unsigned len) {
  int r;
  __asm__ volatile("pushl %%ebp\n\txorl %%ebp, %%ebp\n\tint $0x80\n\tpopl %%ebp"
                   : "=a"(r)
                   : "a"(SYS_mmap2), "b"(0), "c"(len), "d"(PROT_RW), "S"(MAP_PRIVATE_ANON), "D"(-1)
                   : "memory", "cc");
  return r;
}

static unsigned parse_uint(const char *s) {
  unsigned v = 0;
  while (*s >= '0' && *s <= '9') v = v * 10 + (unsigned)(*s++ - '0');
  return v;
}

int main_body(int argc, char **argv) {
  if (argc < 3) { err_str("usage: mmapfill SIZE SEED\n"); return 2; }
  unsigned n = parse_uint(argv[1]);
  unsigned seed = parse_uint(argv[2]);
  if (n == 0 || n > 2097152u) { err_str("mmapfill: size out of range\n"); return 2; }
  int p = sys_mmap2_anon(n);
  if (p < 0 && p > -4096) { err_str("mmapfill: mmap failed\n"); return 3; }
  unsigned char *m = (unsigned char *)p;
  unsigned nonzero = 0;
  for (unsigned i = 0; i < n; i++) if (m[i]) nonzero++;
  unsigned x = seed;
  for (unsigned i = 0; i < n; i++) { x = x * 1103515245u + 12345u; m[i] = (unsigned char)(x >> 16); }
  unsigned sum = 0;
  for (unsigned i = 0; i < n; i++) sum += (unsigned)m[i] * (i + 1);
  put_str("nonzero-before=");
  put_int((int)nonzero);
  put_str("n=");
  put_int((int)n);
  put_str("sum=");
  put_hex(sum);
  if (sys_call3(SYS_munmap, p, (int)n, 0) != 0) { err_str("mmapfill: munmap failed\n"); return 4; }
  put_str("unmapped\n");
  return (int)(sum & 0x7f);
}
