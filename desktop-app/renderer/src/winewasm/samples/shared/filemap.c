/* MAP_SHARED 測試（階段 1 (b)+(c)）：檔案映射（O_CREAT 建立、ftruncate、MAP_SHARED）。
 * 父行程建立檔案並映射；fork 後子行程經由映射寫入 p[1]=42、p[2]=1，然後直接 exit（不做任何同步）。
 * 父行程 wait4 之後：(c) 從映射讀到子行程的寫入；(b) 用同一個描述物件 read() 從檔案讀回同樣的值。
 * 輸出：一行 "mapped=<p[1]> flag=<p[2]> file=<檔案位元組偏移 4 的整數>\n"，離開碼 0。 */
#define O_RDWR 2
#define O_CREAT 0100
#define O_TRUNC 01000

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

void _start_c(void) {
  const char name[] = "sh.dat";
  int fd = sc(5, (int)(unsigned long)name, O_RDWR | O_CREAT | O_TRUNC, 0600);   /* open */
  sc(93, fd, 4096, 0);   /* ftruncate(fd, 4096) */
  volatile int *p = (volatile int *)mmap2(0, 4096, 3, 0x01 /* MAP_SHARED */, fd);
  p[0] = 0; p[1] = 0; p[2] = 0;
  int pid = sc(2, 0, 0, 0);   /* fork */
  if (pid == 0) {
    p[1] = 42;
    p[2] = 1;
    sc(1, 0, 0, 0);   /* exit：不做任何同步 */
  }
  sc4(114, pid, 0, 0, 0);   /* wait4(pid, NULL, 0, NULL)：esi＝rusage＝NULL（sc 不設定 esi，會寫入隨機位址） */
  char fb[4] = {0, 0, 0, 0};
  sc(19, fd, 4, 0);   /* lseek(fd, 4, SEEK_SET)：p[1] 位於位元組偏移 4 */
  sc(3, fd, (int)(unsigned long)fb, 4);   /* read(fd, fb, 4) */
  int fv = (unsigned char)fb[0] | ((unsigned char)fb[1] << 8) | ((unsigned char)fb[2] << 16) | ((unsigned char)fb[3] << 24);
  char out[80] = "mapped=";
  int len = 7;
  put_int(out, &len, p[1]);
  out[len++] = ' '; out[len++] = 'f'; out[len++] = 'l'; out[len++] = 'a'; out[len++] = 'g'; out[len++] = '=';
  put_int(out, &len, p[2]);
  out[len++] = ' '; out[len++] = 'f'; out[len++] = 'i'; out[len++] = 'l'; out[len++] = 'e'; out[len++] = '=';
  put_int(out, &len, fv);
  out[len++] = '\n';
  sc(4, 1, (int)(unsigned long)out, len);   /* write(1, out, len) */
  sc(1, 0, 0, 0);
}

__attribute__((naked, noreturn)) void _start(void) {
  __asm__ volatile("call _start_c\n\tmov $1, %eax\n\txor %ebx, %ebx\n\tint $0x80");
}
