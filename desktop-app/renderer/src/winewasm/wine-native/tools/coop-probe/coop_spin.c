/* 協作執行緒探測：主執行緒完全不呼叫等待，只忙等新執行緒設旗標；再驗建立後立刻等待的情況。
 * 建置（WSL）：i686-w64-mingw32-gcc -O2 -ffreestanding -nostdlib -mwindows -o coop_spin.exe coop_spin.c -Wl,-e,_start@0 -lkernel32
 * 結束碼 0＝兩種都跑到；1＝忙等超過 60 秒仍沒輪到（餓死）；2＝等待失敗。結果另寫到標準輸出。 */
#include <windows.h>
static volatile LONG flag, second;
static DWORD WINAPI th(LPVOID p) { *(volatile LONG *)p = 1; return 0; }
static void say(const char *s, DWORD v) {
  char b[96]; int n = 0, i; char d[12]; DWORD w; while (*s) b[n++] = *s++;
  i = 0; do { d[i++] = '0' + v % 10; v /= 10; } while (v); while (i) b[n++] = d[--i]; b[n++] = '\n';
  WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), b, n, &w, 0);
}
void WINAPI start(void) {
  DWORD id, t0 = GetTickCount(), n = 0; HANDLE h = CreateThread(0, 0, th, (void *)&flag, 0, &id);
  if (!h) ExitProcess(3);
  while (!flag) { n++; if (!(n & 0xffff) && GetTickCount() - t0 > 60000) { say("STARVED loops=", n); ExitProcess(1); } }
  say("SPIN ok loops=", n); say("SPIN ms=", GetTickCount() - t0);
  t0 = GetTickCount(); h = CreateThread(0, 0, th, (void *)&second, 0, &id);
  if (WaitForSingleObject(h, 10000) != WAIT_OBJECT_0 || !second) ExitProcess(2);
  say("WAIT ms=", GetTickCount() - t0);
  ExitProcess(0);
}
