/* 原生（WSL，Linux i386）指令執行器，給 isa_native_diff_test.js 做差分測試用。
 * 用法：native_exec <輸入案例檔> <輸出結果檔>；編譯：gcc -m32 -static -fno-pie -no-pie -O1
 * 固定位址：程式頁 0x20000（RWX）、資料頁 0x21000（256 位元組）。每個案例：
 *   輸入（小端序）：u32 長度、16 位元組程式（不足補 0）、8 個暫存器、u32 EFLAGS、256 位元組資料
 *   輸出：8 個暫存器、u32 EFLAGS（執行後）、256 位元組資料、u32 訊號（0＝正常，否則為 SIGILL／SIGFPE／SIGSEGV 等）
 * 執行前後保護 esp（pushal／popal），程式以 ret 結束；錯誤訊號用 sigsetjmp 回到主迴圈。 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <setjmp.h>
#include <signal.h>
#include <sys/mman.h>

#define CODE_BASE 0x20000u
#define MEM_BASE 0x21000u
#define MEM_LEN 256
#define CODE_LEN 16

static volatile uint32_t ctx[9]; /* 0..7：eax ecx edx ebx ebp esi edi（esp 不交換，見下）；8：EFLAGS */
/* 組合語言直接用到這兩個名字，要保留給連結器（否則 -O1 會丟掉） */
static void (*code_fn)(void) __attribute__((used));
static uint32_t saved_esp __attribute__((used));
static sigjmp_buf jb;

static void on_sig(int sig) { siglongjmp(jb, sig); }

static void run_case(void) {
  __asm__ volatile(
      "pushal\n\t"
      "movl %%esp, saved_esp\n\t"
      "pushl ctx+32\n\t"
      "popfl\n\t"
      "movl ctx+0, %%eax\n\t"
      "movl ctx+4, %%ecx\n\t"
      "movl ctx+8, %%edx\n\t"
      "movl ctx+12, %%ebx\n\t"
      "movl ctx+16, %%ebp\n\t"
      "movl ctx+20, %%esi\n\t"
      "movl ctx+24, %%edi\n\t"
      "call *code_fn\n\t"
      "movl %%eax, ctx+0\n\t"
      "movl %%ecx, ctx+4\n\t"
      "movl %%edx, ctx+8\n\t"
      "movl %%ebx, ctx+12\n\t"
      "movl %%ebp, ctx+16\n\t"
      "movl %%esi, ctx+20\n\t"
      "movl %%edi, ctx+24\n\t"
      "pushfl\n\t"
      "popl ctx+32\n\t"
      "movl saved_esp, %%esp\n\t"
      "popal\n\t"
      ::: "memory", "cc");
}

static int rd(FILE *f, void *p, size_t n) { return fread(p, 1, n, f) == n; }

int main(int argc, char **argv) {
  if (argc != 3) return 2;
  void *m = mmap((void *)CODE_BASE, 0x2000, PROT_READ | PROT_WRITE | PROT_EXEC,
                 MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
  if (m != (void *)CODE_BASE) { perror("mmap"); return 3; }
  code_fn = (void (*)(void))CODE_BASE;
  signal(SIGILL, on_sig);
  signal(SIGFPE, on_sig);
  signal(SIGSEGV, on_sig);
  signal(SIGBUS, on_sig);
  FILE *fi = fopen(argv[1], "rb"), *fo = fopen(argv[2], "wb");
  if (!fi || !fo) return 4;
  uint32_t n;
  if (!rd(fi, &n, 4)) return 5;
  for (uint32_t i = 0; i < n; i++) {
    uint32_t len, regs[8], efl, fault;
    uint8_t code[CODE_LEN], mem[MEM_LEN];
    if (!rd(fi, &len, 4) || !rd(fi, code, CODE_LEN) || !rd(fi, regs, 32) || !rd(fi, &efl, 4) || !rd(fi, mem, MEM_LEN)) return 6;
    memcpy((void *)CODE_BASE, code, len);
    ((uint8_t *)CODE_BASE)[len] = 0xc3; /* ret */
    memcpy((void *)MEM_BASE, mem, MEM_LEN);
    /* ctx 的順序是組合語言用的：0 eax 1 ecx 2 edx 3 ebx 4 ebp 5 esi 6 edi 8 EFLAGS；esp 不交換 */
    ctx[0] = regs[0]; ctx[1] = regs[1]; ctx[2] = regs[2]; ctx[3] = regs[3];
    ctx[4] = regs[5]; ctx[5] = regs[6]; ctx[6] = regs[7];
    ctx[8] = efl;
    fault = (uint32_t)sigsetjmp(jb, 1);
    if (fault == 0) run_case();
    /* 寫出為輸入的順序（eax ecx edx ebx esp ebp esi edi）加 EFLAGS；esp 固定寫 0（不比較） */
    uint32_t out[9] = { ctx[0], ctx[1], ctx[2], ctx[3], 0, ctx[4], ctx[5], ctx[6], ctx[8] };
    fwrite(out, 4, 9, fo);
    fwrite((void *)MEM_BASE, 1, MEM_LEN, fo);
    fwrite(&fault, 4, 1, fo);
  }
  fclose(fo);
  return 0;
}
