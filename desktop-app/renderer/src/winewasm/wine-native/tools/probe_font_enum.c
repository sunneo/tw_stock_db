/* 字型列舉探針：EnumFontFamiliesExA 必須給非 NULL 的 callback（NULL 會在有字型時呼叫空指標）。
   用法：i686-w64-mingw32-gcc -O1 -o probe_font_enum.exe probe_font_enum.c（WSL）；
   wasm：M1_EXE=…/probe_font_enum.exe WINE_FONTS=1 node m0_run.js；原生：WINEPREFIX=/home/user/.m0prefix wine probe_font_enum.exe */
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdio.h>
#include <string.h>

static int families = 0;

static int CALLBACK font_cb(const LOGFONTA *lf, const TEXTMETRICA *tm, DWORD type, LPARAM p) {
  (void)tm; (void)type; (void)p;
  families++;
  if (families <= 3) printf("family %d: %s charset %d\n", families, lf->lfFaceName, lf->lfCharSet);
  return 1;
}

int main(void) {
  LOGFONTA lf; HDC mdc, sdc; HFONT f, old; TEXTMETRICA tm; BOOL ok; int n;
  memset(&lf, 0, sizeof lf);
  lf.lfCharSet = DEFAULT_CHARSET;
  sdc = GetDC(NULL);
  n = EnumFontFamiliesExA(sdc, &lf, font_cb, 0, 0);
  printf("enum ret %d families %d\n", n, families);
  ReleaseDC(NULL, sdc);

  mdc = CreateCompatibleDC(NULL);
  printf("memdc %s\n", mdc ? "ok" : "null");
  memset(&lf, 0, sizeof lf);
  lf.lfHeight = -16;
  lf.lfCharSet = DEFAULT_CHARSET;
  strcpy(lf.lfFaceName, "Arial");
  f = CreateFontIndirectA(&lf);
  old = (HFONT)SelectObject(mdc, f);
  memset(&tm, 0, sizeof tm);
  ok = GetTextMetricsA(mdc, &tm);
  printf("textmetrics ok %d height %ld avg %ld ext %ld\n", ok, tm.tmHeight, tm.tmAveCharWidth, tm.tmExternalLeading);
  SelectObject(mdc, old);
  DeleteObject(f);
  DeleteDC(mdc);
  return 0;
}
