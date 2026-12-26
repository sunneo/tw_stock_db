/* 步驟 2：顏色、游標定位、清除、捲動、讀回、中文（寬字元與字碼頁）、ANSI 控制碼 */
#include <stdio.h>
#include <windows.h>
#include <conio.h>
static HANDLE h;
static void at(int x, int y, int a, const char *s) { COORD c = { (SHORT)x, (SHORT)y }; SetConsoleCursorPosition(h, c); SetConsoleTextAttribute(h, (WORD)a); printf("%s", s); fflush(stdout); }
int main(int argc, char **argv) {
  CONSOLE_SCREEN_BUFFER_INFO b; COORD o = { 0, 0 }, c; DWORD n; int i; CHAR_INFO ci[4]; SMALL_RECT r = { 0, 2, 3, 2 }; COORD sz = { 4, 1 }; char back[16] = ""; WCHAR w[] = L"\x7e41\x9ad4\x4e2d\x6587 WriteConsoleW";
  h = GetStdHandle(STD_OUTPUT_HANDLE); SetConsoleTitleW(L"\x4e3b\x63a7\x53f0\x6e2c\x8a66");
  GetConsoleScreenBufferInfo(h, &b); FillConsoleOutputCharacterA(h, ' ', b.dwSize.X * b.dwSize.Y, o, &n); FillConsoleOutputAttribute(h, 7, b.dwSize.X * b.dwSize.Y, o, &n);
  at(0, 0, 7, ""); printf("size %d x %d window %d x %d", b.dwSize.X, b.dwSize.Y, b.srWindow.Right - b.srWindow.Left + 1, b.srWindow.Bottom - b.srWindow.Top + 1);
  for (i = 0; i < 16; i++) { char t[8]; sprintf(t, " %02d ", i); at(i * 5, 2, i, t); at(i * 5, 3, i << 4 | (i < 8 ? 15 : 0), t); }
  at(10, 5, 0x1f, "+-- (10,5) --+"); at(10, 6, 0x1f, "|            |"); at(10, 7, 0x1f, "+------------+");
  at(0, 9, 14, "UTF-8: \xe4\xb8\xad\xe6\x96\x87\xe9\xa1\xaf\xe7\xa4\xba OK\n");
  SetConsoleTextAttribute(h, 11); WriteConsoleW(h, w, lstrlenW(w), &n, 0);
  SetConsoleOutputCP(950); at(0, 11, 10, "Big5: \xa4\xa4\xa4\xe5\xc5\xe3\xa5\xdc \xa2\x77\xa2\x77 end");
  GetConsoleScreenBufferInfo(h, &b); at(0, 12, 7, ""); printf("cursor after big5 = %d,%d", b.dwCursorPosition.X, b.dwCursorPosition.Y);
  ReadConsoleOutputA(h, ci, sz, o, &r); c.X = 10; c.Y = 5; ReadConsoleOutputCharacterA(h, back, 8, c, &n);
  at(0, 13, 7, ""); printf("read back [%c%c%c] attr %02x [%s]", ci[1].Char.AsciiChar, ci[2].Char.AsciiChar, ci[3].Char.AsciiChar, ci[1].Attributes, back);
  SetConsoleMode(h, 7); printf("\n\x1b[31mred \x1b[1;32mgreen \x1b[44mbg\x1b[0m \x1b[38;5;208m256\x1b[0m \x1b[20;30H<20,30>\x1b[0m"); SetConsoleMode(h, 3);
  at(0, 22, 7, "wrap: "); for (i = 0; i < 80; i++) putchar('a' + i % 26);
  at(0, 16, 7, ""); if (argc > 1) _getch(); return 3;
}
