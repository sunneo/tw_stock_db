/* 字型度量差分探針（原生 vs wasm 對照用）。
   - 不用 "Arial" 這類需要 FontSubstitutes 的名稱，只用字型檔內的實際族名，避免兩邊前綴登錄值不同造成假分歧。
   - 印出：族數（EnumFontFamiliesExA 的每一筆 charset 項目）、各 LOGFONT 族名＋charset（排序後）、
     指定族名的 TEXTMETRICA 全部欄位、一段固定字串的 GetTextExtentPoint32A。
   - 字型來源：
       wasm：WINE_FONTS=1 時宿主覆蓋層把 ai-temp\wine-fonts-src 掛在 /usr/share/fonts，ReadFontDir 掃描加入（不帶參數執行）。
       原生：原生建置沒有字型目錄掃描（無 fontconfig），由探針以 AddFontResourceExA 逐檔加入同一批 18 個 .ttf/.otf（帶 --add 參數）。
   用法（WSL）：i686-w64-mingw32-gcc -O1 -o probe_font_metrics.exe probe_font_metrics.c -lgdi32 -luser32
*/
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdio.h>
#include <string.h>

static const char *FONT_FILES[] = {
  "DejaVuSans-Bold.ttf", "DejaVuSans.ttf",
  "LiberationMono-Bold.ttf", "LiberationMono-BoldItalic.ttf", "LiberationMono-Italic.ttf", "LiberationMono-Regular.ttf",
  "LiberationSans-Bold.ttf", "LiberationSans-BoldItalic.ttf", "LiberationSans-Italic.ttf", "LiberationSans-Regular.ttf",
  "LiberationSerif-Bold.ttf", "LiberationSerif-BoldItalic.ttf", "LiberationSerif-Italic.ttf", "LiberationSerif-Regular.ttf",
  "NotoSansCJKtc-Regular.otf",
};
/* 原生端字型檔所在目錄（Z: = /，與 ai-temp 同一批位元組；SHA-256 由 WSL／Windows 雙邊核對） */
static const char *NATIVE_FONT_DIR = "Z:\\mnt\\c\\Users\\hungfu.lee\\Downloads\\SRC\\tw_stock_db\\ai-temp\\wine-fonts-src\\";

static const char *MEASURE_FACES[] = { "Liberation Sans", "Liberation Serif", "Liberation Mono", "DejaVu Sans" };
#define NFACES (sizeof MEASURE_FACES / sizeof MEASURE_FACES[0])

static int families = 0;
static char names[512][LF_FACESIZE + 16];
static int nnames = 0;

static int CALLBACK font_cb(const LOGFONTA *lf, const TEXTMETRICA *tm, DWORD type, LPARAM p) {
  char line[LF_FACESIZE + 16];
  (void)tm; (void)type; (void)p;
  families++;
  if (nnames < 512) {
    sprintf(line, "%s|%d", lf->lfFaceName, lf->lfCharSet);
    strcpy(names[nnames++], line);
  }
  return 1;
}

static int cmp_str(const void *a, const void *b) { return strcmp((const char *)a, (const char *)b); }

int main(int argc, char **argv) {
  LOGFONTA lf; HDC sdc, mdc; HFONT f, old; TEXTMETRICA tm; BOOL ok; int i, n, added = 0;
  SIZE sz;
  int add = (argc > 1 && strcmp(argv[1], "--add") == 0);

  if (add) {
    for (i = 0; i < (int)(sizeof FONT_FILES / sizeof FONT_FILES[0]); i++) {
      char path[MAX_PATH * 2];
      int r;
      snprintf(path, sizeof path, "%s%s", NATIVE_FONT_DIR, FONT_FILES[i]);
      r = AddFontResourceExA(path, FR_PRIVATE, 0);
      if (r > 0) added++;
      else printf("add FAILED %s err %lu\n", FONT_FILES[i], GetLastError());
    }
    printf("added %d\n", added);
  }

  memset(&lf, 0, sizeof lf);
  lf.lfCharSet = DEFAULT_CHARSET;
  sdc = GetDC(NULL);
  n = EnumFontFamiliesExA(sdc, &lf, font_cb, 0, 0);
  printf("enum ret %d families %d\n", n, families);
  ReleaseDC(NULL, sdc);
  qsort(names, nnames, sizeof names[0], cmp_str);
  for (i = 0; i < nnames; i++) printf("  %s\n", names[i]);

  mdc = CreateCompatibleDC(NULL);
  printf("memdc %s\n", mdc ? "ok" : "null");
  for (i = 0; i < (int)NFACES; i++) {
    memset(&lf, 0, sizeof lf);
    lf.lfHeight = -16;
    lf.lfCharSet = ANSI_CHARSET;
    lf.lfQuality = NONANTIALIASED_QUALITY;
    strcpy(lf.lfFaceName, MEASURE_FACES[i]);
    f = CreateFontIndirectA(&lf);
    old = (HFONT)SelectObject(mdc, f);
    memset(&tm, 0, sizeof tm);
    ok = GetTextMetricsA(mdc, &tm);
    printf("face [%s] ok %d\n", MEASURE_FACES[i], ok);
    printf("  height %ld ascent %ld descent %ld intlead %ld extlead %ld\n",
           tm.tmHeight, tm.tmAscent, tm.tmDescent, tm.tmInternalLeading, tm.tmExternalLeading);
    printf("  avg %ld max %ld weight %ld overhang %ld dpiX %ld dpiY %ld\n",
           tm.tmAveCharWidth, tm.tmMaxCharWidth, tm.tmWeight, tm.tmOverhang, tm.tmDigitizedAspectX, tm.tmDigitizedAspectY);
    printf("  first %u last %u default %u break %u italic %u underl %u strike %u pitch %u charset %u\n",
           tm.tmFirstChar, tm.tmLastChar, tm.tmDefaultChar, tm.tmBreakChar, tm.tmItalic, tm.tmUnderlined,
           tm.tmStruckOut, tm.tmPitchAndFamily, tm.tmCharSet);
    memset(&sz, 0, sizeof sz);
    ok = GetTextExtentPoint32A(mdc, "Hello Wine 0123", 15, &sz);
    printf("  extent ok %d cx %ld cy %ld\n", ok, sz.cx, sz.cy);
    SelectObject(mdc, old);
    DeleteObject(f);
  }
  DeleteDC(mdc);
  return 0;
}
