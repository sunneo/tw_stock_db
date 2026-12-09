/* G3-2 信號樣本：同步錯誤。無效位址存取（SIGSEGV，si_addr）與整數除以零（SIGFPE）；處理器用 siglongjmp 跳出。
 * 故障點只執行一次（直譯路徑、精確的 eip），所以直譯與 JIT 的結果相同。 */
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>

static sigjmp_buf jb;
static volatile int fault_code;
static volatile void *fault_addr;

static void h(int sig, siginfo_t *si, void *uc) {
    (void)uc;
    fault_code = si->si_code;
    fault_addr = si->si_addr;
    siglongjmp(jb, sig);
}

static void do_segv(void) {
    volatile int *p = (volatile int *)0x40000000;   /* 客體 RAM 之外 */
    *p = 1;
}

static void do_fpe(void) {
    volatile int z = 0, x = 1;
    x = x / z;
    printf("not reached %d\n", x);
}

int main(void) {
    struct sigaction sa;
    int r;
    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = h;
    sa.sa_flags = SA_SIGINFO;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGSEGV, &sa, NULL);
    sigaction(SIGFPE, &sa, NULL);

    r = sigsetjmp(jb, 1);
    if (r == 0) {
        do_segv();
        printf("not reached segv\n");
    } else {
        printf("segv sig=%d code=%d addr=%p\n", r, fault_code, (void *)fault_addr);
    }

    r = sigsetjmp(jb, 1);
    if (r == 0) {
        do_fpe();
    } else {
        printf("fpe sig=%d code=%d\n", r, fault_code);
    }

    printf("done\n");
    return 0;
}
