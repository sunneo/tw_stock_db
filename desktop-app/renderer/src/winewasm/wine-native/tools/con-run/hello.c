/* 步驟 1：只印文字。i686-w64-mingw32-gcc -O1 hello.c -o hello.exe */
#include <stdio.h>
#include <windows.h>
int main(void) {
  DWORD n; printf("hello from printf\n"); WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), "WriteFile\r\n", 11, &n, 0);
  WriteConsoleA(GetStdHandle(STD_OUTPUT_HANDLE), "WriteConsoleA\r\n", 15, &n, 0); return 7;
}
