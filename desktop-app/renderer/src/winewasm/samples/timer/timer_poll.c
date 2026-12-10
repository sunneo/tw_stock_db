/* 虛擬時間測試 2：子行程 A 用 poll(NULL, 0, 30) 逾時等待，子行程 B 用 poll(NULL, 0, 10)；
 * 父行程（另一個行程）做 CPU 計算。預期輸出順序（原生與模擬器相同）：B、A、done。獨立於 libc，只用 int 0x80。 */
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

static void child(const char *msg, int len, int ms) {
  sc(168, 0, 0, ms);   /* poll(NULL, 0, ms)：純逾時等待 */
  sc(4, 1, (int)(unsigned long)msg, len);
  sc(1, 0, 0, 0);
}

void _start_c(void) {
  static const char a[] = "A\n", b[] = "B\n", d[] = "done\n";
  int pa = sc(2, 0, 0, 0);
  if (pa == 0) child(a, 2, 30);
  int pb = sc(2, 0, 0, 0);
  if (pb == 0) child(b, 2, 10);
  volatile unsigned acc = 0;
  for (unsigned i = 0; i < 300000; i++) acc += i ^ (acc >> 3);   /* 另一個行程的 CPU 計算 */
  sc4(114, pa, 0, 0, 0);
  sc4(114, pb, 0, 0, 0);
  sc(4, 1, (int)(unsigned long)d, 5);
  sc(1, 0, 0, 0);
}

__attribute__((naked, noreturn)) void _start(void) {
  __asm__ volatile("call _start_c\n\tmov $1, %eax\n\txor %ebx, %ebx\n\tint $0x80");
}
