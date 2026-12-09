/* G3-3b-3：熱迴圈裡最後一次迭代才出錯（JIT 已編譯這段）。迴圈本身沒有記憶體寫入（累加器在暫存器），
   所以 JIT 可以從區塊起點在直譯器重跑，取得精確的 si_addr。 */
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static sigjmp_buf env;
static volatile int hits = 0;

static void handler(int s, siginfo_t *info, void *uc) {
    (void)s; (void)uc;
    hits++;
    printf("sigsegv addr=0x%x code=%d\n", (unsigned)(long)info->si_addr, info->si_code);
    fflush(stdout);
    siglongjmp(env, 1);
}

static int table[64];
static int *ptrs[4001];

static int hot(void) {
    int acc = 0;
    for (int k = 0; k <= 4000; k++) acc ^= *ptrs[k];
    return acc;
}

int main(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = handler;
    sa.sa_flags = SA_SIGINFO;
    sigaction(SIGSEGV, &sa, NULL);
    for (int i = 0; i < 64; i++) table[i] = i;
    for (int k = 0; k < 4000; k++) ptrs[k] = &table[k & 63];
    ptrs[4000] = (int *)0x123;
    if (sigsetjmp(env, 1) == 0) {
        printf("hot=%d\n", hot());
    } else {
        printf("faulted in hot loop\n");
    }
    printf("hits=%d\n", hits);
    return 0;
}
