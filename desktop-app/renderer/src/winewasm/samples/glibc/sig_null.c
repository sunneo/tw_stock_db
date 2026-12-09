/* G3-3b-3：空指標與精確的 SIGSEGV 位址。先跑一個只讀的熱迴圈（讓 JIT 編譯它），再讀取 0x123 與 NULL。
   處理器印出 si_addr 與 si_code，然後 siglongjmp 回到 main 的下一個存取；這些必須與 WSL 原生相同。 */
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static volatile int hits = 0;
static sigjmp_buf env;

static void handler(int s, siginfo_t *info, void *uc) {
    (void)s; (void)uc;
    hits++;
    printf("sigsegv #%d addr=0x%x code=%d\n", hits, (unsigned)(long)info->si_addr, info->si_code);
    fflush(stdout);
    siglongjmp(env, 1);
}

static int table[64];

int main(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = handler;
    sa.sa_flags = SA_SIGINFO;
    sigaction(SIGSEGV, &sa, NULL);
    for (int i = 0; i < 64; i++) table[i] = i;
    long sum = 0;
    for (int k = 0; k < 3000; k++)
        for (int i = 0; i < 64; i++) sum += table[i];   /* 熱迴圈：只讀 */
    printf("sum=%ld\n", sum);
    fflush(stdout);
    volatile int *p = (volatile int *)0x123;
    volatile int *q = NULL;
    int v = 0;
    if (sigsetjmp(env, 1) == 0) { v = *p; printf("no fault at 0x123 v=%d\n", v); }
    if (sigsetjmp(env, 1) == 0) { v = *q; printf("no fault at NULL v=%d\n", v); }
    printf("done hits=%d\n", hits);
    return 0;
}
