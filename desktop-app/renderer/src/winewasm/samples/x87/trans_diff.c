/* x87 超越函數差異測試：fsin fcos fsincos fptan fpatan f2xm1 fyl2x fyl2xp1。
 * 在 WSL 原生與模擬器上執行，輸出 80 位元結果與狀態字（C1 C2 與例外位元）逐行比對。
 * 注意：硬體的超越函數不保證正確捨入；本測試量化差異，不假設位元完全相同。
 * 編譯：gcc -m32 -O0 -mno-sse -mfpmath=387 -static -Wl,-Ttext-segment=0x10000 */
#include <stdio.h>
#include <string.h>
typedef struct { unsigned short se; unsigned long long m; } f80v;
static void to10(const f80v *v, unsigned char *o) { memcpy(o, &v->m, 8); memcpy(o + 8, &v->se, 2); }
static void from10(f80v *v, const unsigned char *i) { memcpy(&v->m, i, 8); memcpy(&v->se, i + 8, 2); }
static const f80v V[] = {
  {0x0000,0}, {0x8000,0}, {0x3fff,0x8000000000000000ULL}, {0xbfff,0x8000000000000000ULL},
  {0x3ffe,0x8000000000000000ULL}, {0x3ffd,0xc000000000000000ULL}, {0x3ffc,0xc000000000000000ULL},
  {0x3ffb,0xcccccccccccccccdULL}, {0xbffe,0xcccccccccccccccdULL}, {0x3ffe,0xc90fdaa22168c235ULL},
  {0x4000,0xc90fdaa22168c235ULL}, {0x4001,0xa000000000000000ULL}, {0x4005,0xc800000000000000ULL},
  {0x400f,0xc350000000000000ULL}, {0x3fef,0x8000000000000000ULL}, {0x3fc0,0x8000000000000000ULL},
  {0x3fb0,0xd000000000000000ULL}, {0x3f8f,0xd000000000000000ULL}, {0xbfc0,0xb504f333f9de6484ULL},
  {0x7fff,0x8000000000000000ULL}, {0xffff,0x8000000000000000ULL}, {0x7fff,0xc000000000000000ULL},
};
#define NV (sizeof(V) / sizeof(V[0]))
static const char *OPN[] = { "fsin", "fcos", "fsincos", "fptan", "fpatan", "f2xm1", "fyl2x", "fyl2xp1" };
static void show(const char *tag, unsigned short se, unsigned long long m, unsigned short sw) {
  printf("%s %04x%016llx sw=%04x\n", tag, se, m, sw);
}
static unsigned short sw_now(void) { unsigned short s; __asm__ __volatile__("fnstsw %0" : "=m"(s)); return s; }
int main(void) {
  unsigned rc, i, j, op;
  for (rc = 0; rc < 4; rc += 3) {                       /* RC 0（最近）與 3（截斷） */
    unsigned short cw = (unsigned short)((rc << 10) | 0x37f);
    for (op = 0; op < 8; op++) {
      for (i = 0; i < NV; i++) {
        for (j = 0; j < (op >= 2 && op != 5 ? NV : 1); j++) {   /* 二元運算用 i 與 j 組合 */
          unsigned char a[10], b[10], r[10]; f80v out; unsigned short sw;
          to10(&V[i], a); to10(&V[j], b);
          __asm__ __volatile__("fninit");
          __asm__ __volatile__("fldcw %0" : : "m"(cw));
          switch (op) {
            case 0: __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");
                    __asm__ __volatile__("fsin"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
            case 1: __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");
                    __asm__ __volatile__("fcos"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
            case 2: __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");
                    __asm__ __volatile__("fsincos"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory");
                    { unsigned char r2[10]; __asm__ __volatile__("fstpt (%0)" : : "r"(r2) : "memory");
                      from10(&out, r2); sw = sw_now(); show("fsincos.cos", out.se, out.m, sw); }
                    break;
            case 3: __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");
                    __asm__ __volatile__("fptan"); __asm__ __volatile__("fstp %%st(0)" ::: "st");
                    __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
            case 4: __asm__ __volatile__("fldt (%0)" : : "r"(b) : "memory");   /* st0 = x */
                    __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");   /* st0 = y, st1 = x */
                    __asm__ __volatile__("fpatan"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
            case 5: __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");
                    __asm__ __volatile__("f2xm1"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
            case 6: __asm__ __volatile__("fldt (%0)" : : "r"(b) : "memory");   /* st0 = x */
                    __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");   /* st0 = y, st1 = x */
                    __asm__ __volatile__("fyl2x"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
            case 7: __asm__ __volatile__("fldt (%0)" : : "r"(b) : "memory");
                    __asm__ __volatile__("fldt (%0)" : : "r"(a) : "memory");
                    __asm__ __volatile__("fyl2xp1"); __asm__ __volatile__("fstpt (%0)" : : "r"(r) : "memory"); break;
          }
          sw = sw_now();
          if (op != 2) { from10(&out, r); show(OPN[op], out.se, out.m, sw); }
          printf("  rc%u i%02zx j%02zx\n", rc, (size_t)i, (size_t)j);
          __asm__ __volatile__("fninit");
        }
      }
    }
  }
  return 0;
}
