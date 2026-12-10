/* fxsave／fxrstor 差異測試：印出 512 位元組中可比較的部分（略過 FIP／FDP／FOP 與 MXCSR 的未定欄位），
 * 再以 fxrstor 還原後讀回 st0 與狀態字。 */
#include <stdio.h>
#include <string.h>
static unsigned char area[512] __attribute__((aligned(16)));
static void hexb(const unsigned char *p, int n) { int i; for (i = 0; i < n; i++) printf("%02x", p[i]); }
int main(void) {
  unsigned char b[10]; unsigned short cw = 0x027f, sw;
  unsigned long long m1 = 0xc90fdaa22168c235ULL;
  unsigned short s1 = 0x4000;
  memset(b, 0, 10); memcpy(b, &m1, 8); memcpy(b + 8, &s1, 2);
  __asm__ __volatile__("fninit");
  __asm__ __volatile__("fldcw %0" : : "m"(cw));
  __asm__ __volatile__("fldt (%0)" : : "r"(b) : "memory");       /* π */
  __asm__ __volatile__("fld1");
  __asm__ __volatile__("fldl2e");
  __asm__ __volatile__("fadd %%st(1), %%st" ::: "st");           /* 產生 PE／C1 */
  __asm__ __volatile__("fld1");
  __asm__ __volatile__("fld1");
  __asm__ __volatile__("fstp %%st(0)" ::: "st");
  __asm__ __volatile__("fstp %%st(0)" ::: "st");
  __asm__ __volatile__("fxsave (%0)" : : "r"(area) : "memory");
  printf("cw="); hexb(area, 2); printf(" sw="); hexb(area + 2, 2); printf(" abr="); hexb(area + 4, 1);
  printf(" mxcsr="); hexb(area + 24, 4); printf(" mask="); hexb(area + 28, 4); printf("\n");
  printf("st="); hexb(area + 32, 128); printf("\n");
  printf("rsv="); hexb(area + 416, 96); printf("\n");   /* XMM 區不比對：無 SSE，原生值來自 C 執行環境 */
  /* 還原後的狀態：讀 st0 與 sw */
  __asm__ __volatile__("fninit");
  __asm__ __volatile__("fxrstor (%0)" : : "r"(area) : "memory");
  __asm__ __volatile__("fstpt (%0)" : : "r"(b) : "memory");
  __asm__ __volatile__("fnstsw %0" : "=m"(sw));
  printf("restored st0="); hexb(b, 10); printf(" sw="); hexb((unsigned char *)&sw, 2); printf("\n");
  return 0;
}
