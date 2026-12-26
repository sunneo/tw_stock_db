/* 步驟 3：整行輸入（退格、方向鍵、歷史、中文）與單鍵讀取 */
#include <stdio.h>
#include <string.h>
#include <windows.h>
#include <conio.h>
static void hex(const char *s) { printf(" ["); while (*s) printf("%02x", (unsigned char)*s++); printf("]\n"); fflush(stdout); }
int main(void) {
  char a[200]; WCHAR w[100]; DWORD n, i; int k, num, polls = 0;
  for (k = 0; k < 3; k++) { printf("line%d> ", k + 1); fflush(stdout); if (!fgets(a, sizeof a, stdin)) { printf("EOF\n"); break; } a[strcspn(a, "\r\n")] = 0; printf("got \"%s\"", a); hex(a); }
  printf("number> "); fflush(stdout); if (scanf("%d", &num) == 1) printf("num=%d\n", num); while ((k = getchar()) != '\n' && k != EOF) ;
  printf("wide> "); fflush(stdout); ReadConsoleW(GetStdHandle(STD_INPUT_HANDLE), w, 99, &n, 0); printf("n=%lu", n); for (i = 0; i < n; i++) printf(" %04x", w[i]); printf("\n");
  printf("getch> "); fflush(stdout); for (k = 0; k != 'q';) { k = _getch(); printf("%02x ", k); if (!k || k == 0xe0) printf("%02x ", _getch()); fflush(stdout); }
  printf("\nkbhit> "); fflush(stdout); while (!_kbhit()) { Sleep(10); polls++; } printf("%c after wait=%d\n", _getch(), polls > 0);
  printf("password> "); fflush(stdout); { HANDLE h = GetStdHandle(STD_INPUT_HANDLE); DWORD m; GetConsoleMode(h, &m); SetConsoleMode(h, m & ~ENABLE_ECHO_INPUT); gets(a); SetConsoleMode(h, m); } printf("len=%d\n", (int)strlen(a));
  return 5;
}
