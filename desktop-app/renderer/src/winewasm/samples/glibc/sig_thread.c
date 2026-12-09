/* G3-2 信號樣本：多執行緒。tgkill 指定執行緒；子執行緒用 pause 等待；被阻塞的信號保持待處理，解除阻塞時才投遞；
 * 處理器確實在目標執行緒上跑（gettid 比對）。 */
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/syscall.h>
#include <unistd.h>

static volatile int child_tid, child_ready;
static volatile int got1, got2, got1_on_target;

static void h(int sig, siginfo_t *si, void *uc) {
    (void)si; (void)uc;
    if (sig == SIGUSR1) {
        got1++;
        got1_on_target = (syscall(SYS_gettid) == child_tid);
    } else {
        got2++;
    }
}

static void *child(void *arg) {
    sigset_t s;
    (void)arg;
    /* 先阻塞 SIGUSR2，再宣告 tid：主執行緒送出的 SIGUSR2 一定是待處理 */
    sigemptyset(&s);
    sigaddset(&s, SIGUSR2);
    pthread_sigmask(SIG_BLOCK, &s, NULL);
    child_tid = (int)syscall(SYS_gettid);
    child_ready = 1;

    while (!got1) pause();
    printf("child got usr1 on target=%d usr2=%d\n", got1_on_target, got2);

    pthread_sigmask(SIG_UNBLOCK, &s, NULL);
    printf("child after unblock usr2=%d\n", got2);
    return NULL;
}

int main(void) {
    struct sigaction sa;
    pthread_t th;

    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = h;
    sa.sa_flags = SA_SIGINFO;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGUSR1, &sa, NULL);
    sigaction(SIGUSR2, &sa, NULL);

    if (pthread_create(&th, NULL, child, NULL) != 0) return 1;
    while (!child_ready) sched_yield();

    syscall(SYS_tgkill, getpid(), child_tid, SIGUSR2);   /* 被阻塞：待處理 */
    syscall(SYS_tgkill, getpid(), child_tid, SIGUSR1);   /* 叫醒子執行緒 */
    pthread_join(th, NULL);
    printf("main done usr1=%d usr2=%d\n", got1, got2);
    return 0;
}
