/* G3-2 信號樣本：非法指令（ud2）→ SIGILL；處理器用 siglongjmp 跳出。只印信號編號（si_code 在不同實作間不同，不比）。 */
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>

static sigjmp_buf jb;

static void h(int sig) { siglongjmp(jb, sig); }

static void do_ud2(void) { __asm__ volatile("ud2"); }

int main(void) {
    struct sigaction sa;
    int r;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = h;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGILL, &sa, NULL);

    r = sigsetjmp(jb, 1);
    if (r == 0) {
        do_ud2();
        printf("not reached\n");
    } else {
        printf("ill sig=%d\n", r);
    }
    printf("done\n");
    return 0;
}
