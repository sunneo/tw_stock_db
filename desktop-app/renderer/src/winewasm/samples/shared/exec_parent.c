/* MAP_SHARED 測試（階段 1 (e)）：子行程寫入共享頁後 execve；execve 前的寫入必須寫回（父行程 wait4 後看得到），
 * 新映像執行後共享映射已消失（新映像不會自動擁有它）。輸出：新映像的 "target\n"，然後父行程的 "shared=<值>\n"。 */
static int sc(int n, int a, int b, int c) {
  int r;
  __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c) : "memory");
  return r;
}
static int sc4(int n, int a, int b, int c, int d) {
  int r;
  __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c), "S"(d) : "memory");
  return r;
}
static unsigned g_pgoff;
static int mmap2(unsigned addr, unsigned len, unsigned prot, unsigned flags, int fd) {
  int r;
  __asm__ volatile("push %%ebp\n\tmovl %7, %%ebp\n\tint $0x80\n\tpop %%ebp"
                   : "=a"(r)
                   : "a"(192), "b"(addr), "c"(len), "d"(prot), "S"(flags), "D"(fd), "m"(g_pgoff)
                   : "memory");
  return r;
}
static void put_int(char *buf, int *len, int v) {
  char tmp[12]; int k = 0;
  if (v < 0) { buf[(*len)++] = '-'; v = -v; }
  do { tmp[k++] = (char)('0' + v % 10); v /= 10; } while (v > 0);
  while (k > 0) buf[(*len)++] = tmp[--k];
}

static const char path[] = "e_target";
static const char *argv_[] = {path, 0};
static const char *envp_[] = {0};

void _start_c(void) {
  volatile int *p = (volatile int *)mmap2(0, 4096, 3, 0x21 /* MAP_SHARED|MAP_ANONYMOUS */, -1);
  p[0] = 0;
  int pid = sc(2, 0, 0, 0);   /* fork */
  if (pid == 0) {
    p[0] = 9;
    sc(11, (int)(unsigned long)path, (int)(unsigned long)argv_, (int)(unsigned long)envp_);   /* execve */
    sc(1, 1, 0, 0);   /* exec 失敗才會到這裡 */
  }
  sc4(114, pid, 0, 0, 0);   /* wait4(pid, NULL, 0, NULL) */
  char out[32] = "shared=";
  int len = 7;
  put_int(out, &len, p[0]);
  out[len++] = '\n';
  sc(4, 1, (int)(unsigned long)out, len);
  sc(1, 0, 0, 0);
}

__attribute__((naked, noreturn)) void _start(void) {
  __asm__ volatile("call _start_c\n\tmov $1, %eax\n\txor %ebx, %ebx\n\tint $0x80");
}
