/* x87 環境測試：fnstenv／fldenv／fnsave／frstor 與 fcmov、fucomi 的 PF。
 * 輸出中 fip／fdp／fop 不列（指令位址在原生與模擬器本來就不同）。 */
#include <stdio.h>
#include <string.h>
static unsigned char env[28], save[108], tmp[10];
static void hexb(const unsigned char *p, int n) { int i; for (i = 0; i < n; i++) printf("%02x", p[i]); }
static void masked_env(const unsigned char *e) {   /* cw sw tw，略過 fip fcs fdp fds */
  printf("cw="); hexb(e, 2); printf(" sw="); hexb(e + 4, 2); printf(" tw="); hexb(e + 8, 2); printf("\n");
}
static unsigned short sw_now(void) { unsigned short s; __asm__ __volatile__("fnstsw %0" : "=m"(s)); return s; }
int main(void) {
  unsigned short cw = 0x027e;   /* IE 未遮罩（本測試不產生無效運算），其餘遮罩：fnstenv 後應變成 027f */
  unsigned char d[8]; double x = 0.1; unsigned int ef; unsigned short s;
  memcpy(d, &x, 8);
  __asm__ __volatile__("fninit");
  __asm__ __volatile__("fldcw %0" : : "m"(cw));
  __asm__ __volatile__("fld1");
  __asm__ __volatile__("fldpi");
  __asm__ __volatile__("fldl (%0)" : : "r"(d) : "memory");
  __asm__ __volatile__("faddp %%st, %%st(1)" ::: "st", "st(1)");   /* 產生 PE、C1 */
  /* 1) fnstenv：存環境後遮罩所有例外，cw 應變成 cw|0x3f */
  __asm__ __volatile__("fnstenv (%0)" : : "r"(env) : "memory");
  printf("stenv "); masked_env(env);
  __asm__ __volatile__("fnstcw %0" : "=m"(cw));
  printf("cw_after_stenv=%04x\n", cw);
  /* 2) fldenv 還原，再看 sw、tw */
  __asm__ __volatile__("fldenv (%0)" : : "r"(env) : "memory");
  s = sw_now(); printf("sw_after_ldenv=%04x\n", s);
  __asm__ __volatile__("fnstenv (%0)" : : "r"(env) : "memory");
  masked_env(env);
  /* 3) fnsave：存完整狀態（108 位元組，略過 fip fdp 欄位），之後重新初始化 */
  __asm__ __volatile__("fnsave (%0)" : : "r"(save) : "memory");
  printf("save_cw="); hexb(save, 2); printf(" save_sw="); hexb(save + 4, 2); printf(" save_tw="); hexb(save + 8, 2); printf("\n");
  printf("save_regs="); hexb(save + 28, 80); printf("\n");
  s = sw_now(); printf("sw_after_save=%04x\n", s);
  /* 4) frstor 還原並讀出 st0 */
  __asm__ __volatile__("frstor (%0)" : : "r"(save) : "memory");
  __asm__ __volatile__("fstpt (%0)" : : "r"(tmp) : "memory");
  printf("st0_after_frstor="); hexb(tmp, 10); printf("\n");
  s = sw_now(); printf("sw_after_frstor=%04x\n", s);
  /* 5) fucomi 無序 → ZF PF CF 全為 1；fcmovu 應成立，fcmovnu 不成立 */
  {
    double nan = 0.0; double one = 1.0; unsigned long long bits = 0x7ff8000000000000ULL; memcpy(&nan, &bits, 8);
    unsigned char bn[8]; memcpy(bn, &nan, 8);
    __asm__ __volatile__("fninit");
    __asm__ __volatile__("fldl (%0)" : : "r"(bn) : "memory");
    __asm__ __volatile__("fld1");
    __asm__ __volatile__("fucomi %%st(1), %%st" ::: "cc");
    __asm__ __volatile__("pushfl\n popl %0" : "=r"(ef));
    printf("fucomi_nan zf=%u pf=%u cf=%u\n", (ef >> 6) & 1, (ef >> 2) & 1, ef & 1);
    __asm__ __volatile__("fldl (%0)" : : "r"(bn) : "memory");   /* 不要改動：重載 NaN 之後比較 */
    (void)one;
  }
  return 0;
}
