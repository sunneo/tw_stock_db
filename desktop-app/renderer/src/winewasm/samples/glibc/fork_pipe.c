/* G3-4：fork＋pipe＋wait。子行程寫管道後結束；父行程讀到 EOF，再用 waitpid 取得結束狀態。
   子行程的 getppid 必須等於父行程的 getpid。 */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void) {
    int fds[2];
    if (pipe(fds) != 0) return 1;
    pid_t me = getpid();
    fflush(stdout);
    pid_t pid = fork();
    if (pid < 0) return 2;
    if (pid == 0) {
        close(fds[0]);
        const char *m = "child says hi\n";
        write(fds[1], m, strlen(m));
        printf("child ppid_ok=%d\n", getppid() == me);
        fflush(stdout);
        close(fds[1]);
        _exit(getppid() == me ? 7 : 8);
    }
    close(fds[1]);
    char buf[64];
    int total = 0, n;
    while ((n = read(fds[0], buf + total, sizeof buf - 1 - total)) > 0) total += n;
    buf[total] = 0;
    close(fds[0]);
    int st = 0;
    pid_t w;
    do { w = waitpid(pid, &st, 0); } while (w < 0 && errno == EINTR);
    printf("parent got: %s", buf);
    printf("waited same=%d exited=%d code=%d\n", w == pid, WIFEXITED(st), WEXITSTATUS(st));
    return 0;
}
