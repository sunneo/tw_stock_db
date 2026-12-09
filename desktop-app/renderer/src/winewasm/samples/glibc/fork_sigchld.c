/* G3-4：SIGCHLD 處理器。子行程結束時父行程的處理器執行一次；wait 可能被它打斷（EINTR），迴圈重試。 */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile int chld = 0;
static volatile int last_sig = 0;

static void on_chld(int s) { chld++; last_sig = s; }

int main(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_chld;
    sigaction(SIGCHLD, &sa, NULL);
    fflush(stdout);
    pid_t p = fork();
    if (p == 0) _exit(4);
    int st = 0;
    pid_t w;
    do { w = waitpid(p, &st, 0); } while (w < 0 && errno == EINTR);
    printf("chld=%d sig=%d waited=%d code=%d\n", chld, last_sig, w == p, WEXITSTATUS(st));
    return 0;
}
