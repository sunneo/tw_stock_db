/* G3-3：O_NONBLOCK 與 FD_CLOEXEC、EAGAIN、EOF、EPIPE、dup 共用旗標、FIONREAD。 */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

int main(void) {
    int p[2];
    if (pipe2(p, O_NONBLOCK | O_CLOEXEC) != 0) { printf("pipe2 failed\n"); return 1; }
    int fl = fcntl(p[0], F_GETFL);
    int fd = fcntl(p[0], F_GETFD);
    printf("getfl nonblock=%d getfd cloexec=%d\n", (fl & O_NONBLOCK) != 0, (fd & FD_CLOEXEC) != 0);
    char b[8];
    ssize_t n = read(p[0], b, sizeof b);
    printf("empty read=%zd errno_eagain=%d\n", n, errno == EAGAIN);
    write(p[1], "abc", 3);
    int avail = -1;
    ioctl(p[0], FIONREAD, &avail);
    printf("fionread=%d\n", avail);
    n = read(p[0], b, sizeof b);
    printf("read=%zd data=%.3s\n", n, b);
    /* dup 的 fd 與原來的共用 O_NONBLOCK（同一個開啟的描述） */
    int d = dup(p[0]);
    int dfl = fcntl(d, F_GETFL);
    printf("dup shares nonblock=%d\n", (dfl & O_NONBLOCK) != 0);
    fcntl(d, F_SETFL, fl & ~O_NONBLOCK);
    printf("after clear via dup, orig nonblock=%d\n", (fcntl(p[0], F_GETFL) & O_NONBLOCK) != 0);
    close(d);
    /* 寫端關閉後讀到 EOF */
    close(p[1]);
    n = read(p[0], b, sizeof b);
    printf("eof read=%zd\n", n);
    close(p[0]);
    /* 讀端關閉後寫入：SIGPIPE 忽略時回 EPIPE */
    int q[2];
    pipe(q);
    signal(SIGPIPE, SIG_IGN);
    close(q[0]);
    n = write(q[1], "x", 1);
    printf("epipe write=%zd errno_epipe=%d\n", n, errno == EPIPE);
    close(q[1]);
    /* dup2 把 fd 換到指定編號 */
    int r[2];
    pipe(r);
    int target = dup2(r[1], 17);
    printf("dup2 target=%d\n", target);
    write(17, "Z", 1);
    char z = 0;
    read(r[0], &z, 1);
    printf("via dup2 got=%c\n", z);
    close(17); close(r[0]); close(r[1]);
    printf("done\n");
    return 0;
}
