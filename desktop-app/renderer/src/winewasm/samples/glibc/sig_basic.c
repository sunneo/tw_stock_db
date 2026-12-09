/* G3-2 信號樣本：sigaction 處理器、raise／kill 投遞、SA_SIGINFO 的 si_code 與 si_pid、SIG_IGN、SA_RESETHAND。
 * 輸出只含確定性的值（不印 pid、tid、位址），WSL 原生與 webwine 必須逐位元組一致。 */
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static volatile int seen_usr1, seen_usr2, once;
static volatile int last_code, pid_ok;

static void h(int sig, siginfo_t *si, void *uc) {
    (void)uc;
    if (sig == SIGUSR1) { seen_usr1++; last_code = si->si_code; }
    else if (sig == SIGUSR2) { seen_usr2++; pid_ok = (si->si_pid == getpid()); }
    else if (sig == SIGTERM) { once++; }
    printf("handler sig=%d code=%d\n", sig, si->si_code);
}

int main(void) {
    struct sigaction sa, old;
    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = h;
    sa.sa_flags = SA_SIGINFO;
    sigemptyset(&sa.sa_mask);
    if (sigaction(SIGUSR1, &sa, NULL) != 0) return 1;
    if (sigaction(SIGUSR2, &sa, NULL) != 0) return 2;

    raise(SIGUSR1);
    printf("after raise usr1=%d code=%d\n", seen_usr1, last_code);

    kill(getpid(), SIGUSR2);
    printf("after kill usr2=%d pid_ok=%d\n", seen_usr2, pid_ok);

    /* SIG_IGN：不會投遞 */
    signal(SIGUSR1, SIG_IGN);
    raise(SIGUSR1);
    printf("ignored usr1=%d\n", seen_usr1);

    /* sigaction 查詢：舊的處理器是 SIG_IGN */
    sigaction(SIGUSR1, NULL, &old);
    printf("usr1 is ign=%d\n", old.sa_handler == SIG_IGN);

    /* SA_RESETHAND：處理器只跑一次，之後恢復預設（SIGTERM 的預設是結束，所以只用第一次） */
    memset(&sa, 0, sizeof sa);
    sa.sa_sigaction = h;
    sa.sa_flags = SA_SIGINFO | SA_RESETHAND;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, NULL);
    raise(SIGTERM);
    sigaction(SIGTERM, NULL, &old);
    printf("term once=%d reset_to_default=%d\n", once, old.sa_handler == SIG_DFL);

    printf("done\n");
    return 0;
}
