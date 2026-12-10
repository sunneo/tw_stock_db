/* execve 目標映像：只印一行 "target\n" 然後離開。 */
static int sc(int n, int a, int b, int c) {
  int r;
  __asm__ volatile("int $0x80" : "=a"(r) : "a"(n), "b"(a), "c"(b), "d"(c) : "memory");
  return r;
}
void _start_c(void) {
  static const char msg[] = "target\n";
  sc(4, 1, (int)(unsigned long)msg, 7);
  sc(1, 0, 0, 0);
}
__attribute__((naked, noreturn)) void _start(void) {
  __asm__ volatile("call _start_c\n\tmov $1, %eax\n\txor %ebx, %ebx\n\tint $0x80");
}
