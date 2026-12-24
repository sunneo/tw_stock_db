/* lstrcmpiA／lstrcmpA 對照程式：固定亂數種子產生字串對，逐筆印出比較結果的正負號。
 * 在客體 Wine 裡分別以 WINE_STRCMP_ACCEL=0（原函式）與預設（快速路徑）各跑一次，輸出必須相同。
 * 建置：i686-w64-mingw32-gcc -O2 -o strcmp_diff.exe strcmp_diff.c */
#include <windows.h>
#include <stdio.h>
static unsigned seed = 20261224;
static unsigned rnd(unsigned n) { seed = seed * 1103515245u + 12345u; return (seed >> 16) % n; }
static const char alpha[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
static const char punct[] = "_.\\ -'!#$%&()+,;=@[]^`{}~";
static char pick(void) { return rnd(8) ? alpha[rnd(rnd(3) ? 62 : 8)] : punct[rnd(sizeof(punct) - 1)]; }
int main(void)
{
    int k, i, lt = 0, eq = 0, gt = 0;
    char line[101], cs[101];
    for (k = 0; k < 40000; k++) {
        char a[32], b[32];
        int la = rnd(12), lb, mode = rnd(4), r;
        for (i = 0; i < la; i++) a[i] = pick();
        a[la] = 0;
        lstrcpyA(b, a); lb = la;
        if (mode == 0) { lb = rnd(12); for (i = 0; i < lb; i++) b[i] = pick(); b[lb] = 0; }
        else if (mode == 1 && la) { b[rnd(la)] = pick(); }
        else if (mode == 2) { if (rnd(2) && lb) b[--lb] = 0; else { b[lb++] = pick(); b[lb] = 0; } }
        else { for (i = 0; i < lb; i++) if (b[i] >= 'a' && b[i] <= 'z' && rnd(2)) b[i] -= 32; }
        r = lstrcmpA(a, b);
        cs[k % 100] = r < 0 ? '<' : r > 0 ? '>' : '=';
        r = lstrcmpiA(a, b);
        if (r < 0) lt++; else if (r > 0) gt++; else eq++;
        line[k % 100] = r < 0 ? '<' : r > 0 ? '>' : '=';
        if (k % 100 == 99) { line[100] = cs[100] = 0; printf("R%03d %s\nS%03d %s\n", k / 100, line, k / 100, cs); }
    }
    printf("DONE lcid=%04lx lt=%d eq=%d gt=%d\n", GetThreadLocale(), lt, eq, gt);
    return 0;
}
