/* G3-2 信號樣本：遮罩。阻塞時投遞延後、sigpending 看得到、解除阻塞時在 sigprocmask 返回前投遞、SIG_SETMASK 還原。 */
#include <signal.h>
#include <stdio.h>
#include <string.h>

static volatile int count;

static void h(int sig) {
    count++;
    printf("handler sig=%d count=%d\n", sig, count);
}

int main(void) {
    struct sigaction sa;
    sigset_t s, old, pend, cur;

    memset(&sa, 0, sizeof sa);
    sa.sa_handler = h;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGUSR1, &sa, NULL);

    sigemptyset(&s);
    sigaddset(&s, SIGUSR1);
    sigprocmask(SIG_BLOCK, &s, &old);

    raise(SIGUSR1);
    printf("blocked: count=%d\n", count);

    sigpending(&pend);
    printf("pending usr1=%d\n", sigismember(&pend, SIGUSR1));

    sigprocmask(SIG_UNBLOCK, &s, NULL);
    printf("unblocked: count=%d\n", count);

    sigprocmask(SIG_SETMASK, &old, NULL);
    sigprocmask(SIG_BLOCK, NULL, &cur);
    printf("restored: usr1 blocked=%d\n", sigismember(&cur, SIGUSR1));

    /* sa_mask：處理器執行期間，sa_mask 裡的信號先被阻塞 */
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = h;
    sigemptyset(&sa.sa_mask);
    sigaddset(&sa.sa_mask, SIGUSR2);
    sigaction(SIGUSR1, &sa, NULL);
    raise(SIGUSR1);
    sigprocmask(SIG_BLOCK, NULL, &cur);
    printf("after handler: usr2 blocked=%d\n", sigismember(&cur, SIGUSR2));

    printf("done count=%d\n", count);
    return 0;
}
