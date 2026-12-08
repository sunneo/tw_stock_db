/* 原生對照執行器（L-M2 量測用）。Windows 32 位元（i686-w64-mingw32 gcc，-m32 -O2）。
 *
 * 兩種模式：
 *   native_runner asm <blob.bin> <reps>
 *       把 workloads.js 組出的「同一份機器碼」映射成可執行記憶體，用函式指標呼叫 reps 次。
 *       這是原生 x86 執行同一份指令流；編譯器只用來編這個執行器，機器碼不經過編譯器。
 *       blob 格式（小端）：u32 len；u32 npatch；u32 patch[npatch]（imm32 位移，寫入資料區位址）；u8 code[len]。
 *   native_runner c <sum|mem|fib> <arg...> <reps>
 *       C 版等價實作（gcc -O2）。參數來自命令列，編譯器不能把它算成常數。
 *       mem 版用 volatile 指標，記憶體存取與 asm 版一樣要真的進記憶體。
 *
 * 輸出一行：RESULT <eax 結果> <總奈秒> <reps>。計時用 QueryPerformanceCounter，只包 reps 次呼叫。
 */
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

typedef int (__cdecl *fn_t)(void);

static double qpc_ns(LARGE_INTEGER a, LARGE_INTEGER b, LARGE_INTEGER f) {
    return (double)(b.QuadPart - a.QuadPart) * 1e9 / (double)f.QuadPart;
}

__attribute__((noinline)) static int c_sum(int n) {
    unsigned int eax = 0;
    int ecx = n;
    do { eax += (unsigned int)ecx; ecx--; } while (ecx != 0);
    return (int)eax;
}

__attribute__((noinline)) static int c_mem(int n, int k, volatile int *mem) {
    unsigned int eax = 0;
    int r, i;
    for (r = 0; r < k; r++) {
        for (i = 0; i < n; i++) mem[i] = n - i;
        for (i = 0; i < n; i++) eax += (unsigned int)mem[i];
    }
    return (int)eax;
}

__attribute__((noinline)) static int c_fib(int n) {
    return n < 2 ? n : c_fib(n - 1) + c_fib(n - 2);
}

static int run_asm(const char *path, int reps) {
    FILE *f = fopen(path, "rb");
    unsigned int len, np, i;
    unsigned int *patch;
    unsigned char *code, *data;
    fn_t fn;
    LARGE_INTEGER t0, t1, freq;
    volatile int result = 0;
    int r;
    if (!f) { fprintf(stderr, "cannot open %s\n", path); return 2; }
    if (fread(&len, 4, 1, f) != 1 || fread(&np, 4, 1, f) != 1) { fprintf(stderr, "bad blob\n"); return 2; }
    patch = (unsigned int *)malloc(4 * (np ? np : 1));
    if (fread(patch, 4, np, f) != np) { fprintf(stderr, "bad patch table\n"); return 2; }
    code = (unsigned char *)VirtualAlloc(NULL, len, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    data = (unsigned char *)VirtualAlloc(NULL, 65536, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!code || !data) { fprintf(stderr, "VirtualAlloc failed\n"); return 2; }
    if (fread(code, 1, len, f) != len) { fprintf(stderr, "short code\n"); return 2; }
    fclose(f);
    for (i = 0; i < np; i++) {
        unsigned int addr = (unsigned int)(uintptr_t)data;
        memcpy(code + patch[i], &addr, 4);
    }
    fn = (fn_t)(void *)code;
    QueryPerformanceFrequency(&freq);
    result = fn();                          /* 暖機＋結果 */
    QueryPerformanceCounter(&t0);
    for (r = 0; r < reps; r++) result = fn();
    QueryPerformanceCounter(&t1);
    printf("RESULT %d %.0f %d\n", (int)result, qpc_ns(t0, t1, freq), reps);
    return 0;
}

static int run_c(const char *name, int argc, char **argv) {
    int reps = atoi(argv[argc - 1]);
    LARGE_INTEGER t0, t1, freq;
    volatile int result = 0;
    int r;
    volatile int *mem = NULL;
    int a1 = 0, a2 = 0;
    QueryPerformanceFrequency(&freq);
    if (strcmp(name, "sum") == 0) {
        a1 = atoi(argv[0]);
        result = c_sum(a1);
        QueryPerformanceCounter(&t0);
        for (r = 0; r < reps; r++) result = c_sum(*(volatile int *)&a1);   /* volatile 讀取：避免 gcc 把純函式呼叫提到迴圈外 */
    } else if (strcmp(name, "mem") == 0) {
        a1 = atoi(argv[0]); a2 = atoi(argv[1]);
        mem = (volatile int *)VirtualAlloc(NULL, 65536, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
        result = c_mem(a1, a2, mem);
        QueryPerformanceCounter(&t0);
        for (r = 0; r < reps; r++) result = c_mem(*(volatile int *)&a1, *(volatile int *)&a2, mem);
    } else if (strcmp(name, "fib") == 0) {
        a1 = atoi(argv[0]);
        result = c_fib(a1);
        QueryPerformanceCounter(&t0);
        for (r = 0; r < reps; r++) result = c_fib(*(volatile int *)&a1);
    } else {
        fprintf(stderr, "unknown workload %s\n", name);
        return 2;
    }
    QueryPerformanceCounter(&t1);
    printf("RESULT %d %.0f %d\n", (int)result, qpc_ns(t0, t1, freq), reps);
    return 0;
}

int main(int argc, char **argv) {
    if (argc >= 4 && strcmp(argv[1], "asm") == 0) return run_asm(argv[2], atoi(argv[3]));
    if (argc >= 4 && strcmp(argv[1], "c") == 0) return run_c(argv[2], argc - 3, argv + 3);
    fprintf(stderr, "usage: native_runner asm <blob> <reps> | native_runner c <sum|mem|fib> <args...> <reps>\n");
    return 2;
}
