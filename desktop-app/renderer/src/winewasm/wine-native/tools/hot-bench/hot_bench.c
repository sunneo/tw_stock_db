/* 熱點小測試：仿未最佳化遊戲碼的幾種型態，同一個執行檔在本機原生與我們的翻譯器裡各跑一次比倍數。
 * 建置：i686-w64-mingw32-gcc -O0 -march=i586 -mfpmath=387 -fno-omit-frame-pointer -o hot_bench.exe hot_bench.c
 * 用法：hot_bench.exe [倍率]（預設 1；直譯很慢時用小一點的倍率，結果印「每單位毫秒」） */
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>

#define NP 7680
typedef struct { unsigned alive, flags, age, x, y, life, z[43]; } Particle; /* 196 位元組 */
static Particle P[NP];
static volatile unsigned sink;

/* 1 粒子更新：逐筆呼叫、堆疊區域變數、讀改寫結構欄位 */
static void upd(Particle *p, unsigned dt)
{
    unsigned died = 0, d = dt;
    if (!p->alive) return;
    if (!(p->flags & 8)) return;
    p->age += dt; p->x += dt; p->y += dt;
    if (p->y > p->life) { p->y -= p->life; died = 1; }
    sink += died + d;
}
static void k_particles(int n) { int i, k; for (k = 0; k < n; k++) for (i = 0; i < NP; i++) upd(&P[i], 3); }

/* 2 頂點與矩陣（x87 浮點堆疊） */
static float M[16], V[1024][4], O[1024][4];
static void xform(const float *v, float *o)
{
    int c;
    for (c = 0; c < 4; c++) o[c] = v[0] * M[c] + v[1] * M[4 + c] + v[2] * M[8 + c] + M[12 + c];
    if (o[3] > 0.0001f) { float iw = 1.0f / o[3]; o[0] *= iw; o[1] *= iw; o[2] *= iw; }
}
static void setcw(unsigned short cw) { __asm__ volatile("fldcw %0" :: "m"(cw)); }
/* MinGW 啟動時精度是 80 位元；遊戲（MSVC）是 53 位元，Direct3D 再降成 24 位元 */
static void k_float(int n) { int i, k; for (k = 0; k < n; k++) for (i = 0; i < 1024; i++) xform(V[i], O[i]); }

/* 3 反覆呼叫小函式與返回 */
static int leaf(int a) { return a + 1; }
static int mid(int a) { return leaf(a) + leaf(a + 2); }
static void k_call(int n) { int i, s = 0; for (i = 0; i < n * 100000; i++) s += mid(i); sink += s; }

/* 4 間接呼叫（函式指標表） */
static int f0(int a) { return a + 1; } static int f1(int a) { return a ^ 3; }
static int f2(int a) { return a * 5; } static int f3(int a) { return a - 7; }
static int (*volatile TAB[4])(int) = { f0, f1, f2, f3 };
static void k_indirect(int n) { int i, s = 0; for (i = 0; i < n * 200000; i++) s = TAB[i & 3](s); sink += s; }

/* 5 記憶體讀寫（每次存取都要權限檢查） */
static unsigned A[16384], B[16384];
static void k_memory(int n) { int i, k; for (k = 0; k < n * 16; k++) for (i = 0; i < 16384; i++) B[i] = A[i] + B[(i + 1) & 16383]; }

/* 6 旗標與分支 */
static void k_flags(int n)
{
    int i; unsigned x = 12345, c = 0;
    for (i = 0; i < n * 300000; i++) { x = x * 1103515245u + 12345u; if ((int)x < 0) c++; if (x > 0x7fffffffu / 2) c += 2; if (x & 0x100) c--; }
    sink += c;
}

int main(int argc, char **argv)
{
    static const struct { const char *name; void (*f)(int); int n; } K[] = {
        { "particles", k_particles, 40 }, { "float80", k_float, 100 }, { "float53", k_float, 300 }, { "float24", k_float, 300 }, { "call", k_call, 30 },
        { "indirect", k_indirect, 30 }, { "memory", k_memory, 30 }, { "flags", k_flags, 30 } };
    double scale = argc > 1 ? atof(argv[1]) : 1.0;
    LARGE_INTEGER f, a, b;
    int i, r;
    for (i = 0; i < NP; i++) { P[i].alive = (i & 3) != 0; P[i].flags = 8; P[i].life = 1000; }
    for (i = 0; i < 16; i++) M[i] = (i % 5 == 0) ? 1.0f : 0.01f * i;
    for (i = 0; i < 1024; i++) { V[i][0] = i * 0.5f; V[i][1] = i * 0.25f; V[i][2] = 1.0f + i; V[i][3] = 1.0f; }
    for (i = 0; i < 16384; i++) A[i] = i;
    QueryPerformanceFrequency(&f);
    for (i = 0; i < 8; i++) {
        int n = (int)(K[i].n * scale); if (n < 1) n = 1;
        setcw(K[i].name[5] == '2' ? 0x007F : K[i].name[5] == '5' ? 0x027F : 0x037F);
        for (r = 0; r < 2; r++) {
            QueryPerformanceCounter(&a); K[i].f(n); QueryPerformanceCounter(&b);
            printf("B %s %d n=%d ms=%.2f unit=%.4f\n", K[i].name, r, n, (b.QuadPart - a.QuadPart) * 1000.0 / f.QuadPart,
                   (b.QuadPart - a.QuadPart) * 1000.0 / f.QuadPart / n);
            fflush(stdout);
        }
    }
    return 0;
}
