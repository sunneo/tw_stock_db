/* G3-4：子行程的結束狀態：正常結束的代碼、被信號（SIGTERM、SIGSEGV）殺死、沒有子行程時 wait 回 ECHILD。 */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void) {
    int st = 0;
    fflush(stdout);
    pid_t a = fork();
    if (a == 0) _exit(3);
    waitpid(a, &st, 0);
    printf("exit: exited=%d code=%d\n", WIFEXITED(st), WEXITSTATUS(st));
    fflush(stdout);

    pid_t b = fork();
    if (b == 0) { raise(SIGTERM); _exit(9); }
    waitpid(b, &st, 0);
    printf("term: signaled=%d sig=%d\n", WIFSIGNALED(st), WTERMSIG(st));
    fflush(stdout);

    pid_t c = fork();
    if (c == 0) { volatile int *p = (volatile int *)0x123; *p = 1; _exit(0); }
    waitpid(c, &st, 0);
    printf("segv: signaled=%d sig=%d\n", WIFSIGNALED(st), WTERMSIG(st));
    fflush(stdout);

    errno = 0;
    int r = waitpid(-1, &st, 0);
    printf("nochild: r=%d errno=%d\n", r, errno);
    return 0;
}
