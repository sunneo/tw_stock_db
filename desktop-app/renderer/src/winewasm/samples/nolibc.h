/* 最小的 Linux i386 執行環境（無 libc）。_start 從初始堆疊取 argc／argv／envp，呼叫 main_entry。
 * 系統呼叫：int 0x80，eax＝號碼，ebx／ecx／edx＝參數，結果在 eax。 */
#define SYS_read 3
#define SYS_write 4
#define SYS_exit 1
#define SYS_brk 45

static __attribute__((unused)) int sys_call3(int n, int a, int b, int c) {
  int r;
  __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c) : "memory");
  return r;
}
static __attribute__((unused)) int sys_read(int fd, void *buf, int n) { return sys_call3(SYS_read, fd, (int)buf, n); }
static __attribute__((unused)) int sys_write(int fd, const void *buf, int n) { return sys_call3(SYS_write, fd, (int)buf, n); }
static __attribute__((unused)) int sys_brk(int addr) { return sys_call3(SYS_brk, addr, 0, 0); }
static __attribute__((unused)) __attribute__((noreturn)) void sys_exit(int code) { sys_call3(SYS_exit, code, 0, 0); for (;;) { } }

static __attribute__((unused)) int slen(const char *s) { int n = 0; while (s[n]) n++; return n; }
static __attribute__((unused)) void put_str(const char *s) { sys_write(1, s, slen(s)); }

static __attribute__((unused)) void put_int(int v) {
  char buf[16];
  int i = 16;
  unsigned u = v < 0 ? 0u - (unsigned)v : (unsigned)v;
  buf[--i] = '\n';
  do { buf[--i] = (char)('0' + u % 10); u /= 10; } while (u);
  if (v < 0) buf[--i] = '-';
  sys_write(1, buf + i, 16 - i);
}

static __attribute__((unused)) void put_hex(unsigned v) {
  char buf[12];
  int i = 12;
  buf[--i] = '\n';
  do { unsigned d = v & 15; buf[--i] = (char)(d < 10 ? '0' + d : 'a' + d - 10); v >>= 4; } while (v);
  sys_write(1, buf + i, 12 - i);
}

/* 讀完 stdin 到 buf（最多 cap 位元組），回傳長度 */
static __attribute__((unused)) int read_all(char *buf, int cap) {
  int n = 0;
  for (;;) {
    int r = sys_read(0, buf + n, cap - n);
    if (r <= 0) break;
    n += r;
    if (n >= cap) break;
  }
  return n;
}

int main_body(int argc, char **argv);
void main_entry(unsigned *sp) __attribute__((used, noreturn));
void main_entry(unsigned *sp) {
  int argc = (int)sp[0];
  char **argv = (char **)(sp + 1);
  sys_exit(main_body(argc, argv));
}

__asm__(".text\n"
        ".globl _start\n"
        "_start:\n"
        "  xor %ebp, %ebp\n"
        "  mov %esp, %eax\n"
        "  push %eax\n"
        "  call main_entry\n"
        "  hlt\n");
