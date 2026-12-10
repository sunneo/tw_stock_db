/* MAP_SHARED 測試（階段 1 (a)+(d)）：父子行程用同一個匿名 MAP_SHARED 頁輪流自旋等旗標，
 * 每人遞增計數器 N 次。正確結果 counter=2N（同步不正確時會遺失更新或死鎖）。
 * 獨立於 libc（只用 int 0x80），編譯：gcc -m32 -nostdlib -static -O1 -fno-stack-protector -e _start
 * 輸出一行 "counter=<值>\n"，離開碼 0。 */
#define N 200

static int sc(int n, int a, int b, int c) {
  int r;
  __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c) : "memory");
  return r;
}

static int sc4(int n, int a, int b, int c, int d) {   /* 需要第四個參數（esi）的系統呼叫 */
  int r;
  __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c), "S"(d) : "memory");
  return r;
}

static unsigned g_pgoff;   /* mmap2 的第六個參數（ebp）：用全域變數傳入，避免佔用 ebp 以外的暫存器 */
static int mmap2(unsigned addr, unsigned len, unsigned prot, unsigned flags, int fd) {
  int r;
  __asm__ volatile("push %%ebp\n\tmovl %7, %%ebp\n\tint $0x80\n\tpop %%ebp"
                   : "=a"(r)
                   : "a"(192), "b"(addr), "c"(len), "d"(prot), "S"(flags), "D"(fd), "m"(g_pgoff)
                   : "memory");
  return r;
}

void _start_c(void) {
  volatile int *p = (volatile int *)mmap2(0, 4096, 3, 0x21 /* MAP_SHARED|MAP_ANONYMOUS */, -1);
  p[0] = 0;   /* 計數器 */
  p[1] = 0;   /* 輪到誰：0＝父，1＝子 */
  int pid = sc(2, 0, 0, 0);   /* fork */
  if (pid == 0) {
    for (int i = 0; i < N; i++) {
      while (p[1] != 1) { }
      p[0] = p[0] + 1;
      p[1] = 0;
    }
    sc(1, 0, 0, 0);   /* exit(0) */
  }
  for (int i = 0; i < N; i++) {
    while (p[1] != 0) { }
    p[0] = p[0] + 1;
    p[1] = 1;
  }
  sc4(114, pid, 0, 0, 0);   /* wait4(pid, NULL, 0, NULL)：esi＝rusage＝NULL（sc 不設定 esi，核心會寫入隨機位址） */
  char buf[32] = "counter=";
  int v = p[0], k = 0, digits[12];
  do { digits[k++] = v % 10; v /= 10; } while (v > 0);
  int len = 8;
  while (k > 0) buf[len++] = (char)('0' + digits[--k]);
  buf[len++] = '\n';
  sc(4, 1, (int)(unsigned long)buf, len);   /* write(1, buf, len) */
  sc(1, 0, 0, 0);   /* exit(0) */
}

__attribute__((naked, noreturn)) void _start(void) {
  __asm__ volatile("call _start_c\n\tmov $1, %eax\n\txor %ebx, %ebx\n\tint $0x80");
}
