/* G3-3b-3：JIT 回退路徑的測試。先用有效的表格把 hot2 的迴圈編譯（熱迴圈，只讀、沒有記憶體寫入），
   再以未對映的位址 0xfffff3d4 呼叫：第一次讀取在已編譯的區塊裡越界，JIT 必須經直譯器重跑取得精確的 si_addr。
   處理器印完就結束（不回到客體程式，避免 longjmp 的檢查）。 */
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static void handler(int s, siginfo_t *info, void *uc) {
    (void)s; (void)uc;
    printf("sigsegv addr=0x%x code=%d\n", (unsigned)(long)info->si_addr, info->si_code);
    fflush(stdout);
    _exit(0);
}

static int table[4096];

__attribute__((noinline)) static int hot2(int *p, int n) {
    int acc = 0;
    for (int k = 0; k < n; k++) acc += *p++;
    return acc;
}

int main(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = handler;
    sa.sa_flags = SA_SIGINFO;
    sigaction(SIGSEGV, &sa, NULL);
    for (int i = 0; i < 4096; i++) table[i] = i & 63;
    printf("warm=%d\n", hot2(table, 3000));
    fflush(stdout);
    printf("hot=%d\n", hot2((int *)0xfffff3d4u, 4));
    printf("not reached\n");
    return 0;
}
