/* BCD 差異測試：fbld（載入）與 fbstp（儲存，四種 RC）。輸出 10 位元組的 BCD 與狀態字。 */
#include <stdio.h>
#include <string.h>
static void hexb(const unsigned char *p, int n) { int i; for (i = 0; i < n; i++) printf("%02x", p[i]); }
static unsigned short sw_now(void) { unsigned short s; __asm__ __volatile__("fnstsw %0" : "=m"(s)); return s; }
int main(void) {
  /* 幾組 BCD 輸入：正、負、負零、0、最大 18 位數、含小數用的 fbstp 來源 */
  static const unsigned char in[][10] = {
    {0x00,0,0,0,0,0,0,0,0,0x00}, {0x00,0,0,0,0,0,0,0,0,0x80}, {0x42,0x13,0,0,0,0,0,0,0,0x00},
    {0x42,0x13,0,0,0,0,0,0,0,0x80}, {0x78,0x56,0x34,0x12,0x90,0x78,0x56,0x34,0x12,0x00},
    {0x99,0x99,0x99,0x99,0x99,0x99,0x99,0x99,0x99,0x00}, {0x99,0x99,0x99,0x99,0x99,0x99,0x99,0x99,0x99,0x80},
    {0x01,0,0,0,0,0,0,0,0,0x00}, {0x25,0,0,0,0,0,0,0,0,0x80},
  };
  static const double src[] = { 0.0, -0.0, 0.5, 1.5, 2.5, -2.5, 123.75, -123.25, 999999999999999999.0,
    1000000000000000000.0, 1e20, -0.4, 0.49999, 1234567.0, -7.0, 0.0001 };
  unsigned i, rc;
  for (i = 0; i < sizeof(in) / sizeof(in[0]); i++) {
    unsigned char b[10]; memcpy(b, in[i], 10);
    __asm__ __volatile__("fninit");
    __asm__ __volatile__("fbld (%0)" : : "r"(b) : "memory");
    { unsigned char t[10]; __asm__ __volatile__("fstpt (%0)" : : "r"(t) : "memory");
      printf("fbld i%u ", i); hexb(t, 10); printf(" sw=%04x\n", sw_now()); }
  }
  for (rc = 0; rc < 4; rc++) {
    unsigned short cw = (unsigned short)((rc << 10) | 0x37f);
    for (i = 0; i < sizeof(src) / sizeof(src[0]); i++) {
      unsigned char out[10]; unsigned short sw;
      double d = src[i];
      memset(out, 0xaa, 10);
      __asm__ __volatile__("fninit");
      __asm__ __volatile__("fldcw %0" : : "m"(cw));
      __asm__ __volatile__("fldl (%0)" : : "r"(&d) : "memory");
      __asm__ __volatile__("fbstp (%0)" : : "r"(out) : "memory");
      sw = sw_now();
      printf("fbstp rc%u i%02u ", rc, i); hexb(out, 10); printf(" sw=%04x\n", sw);
    }
  }
  return 0;
}
