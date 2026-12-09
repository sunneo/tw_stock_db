/* G3-3b：eventfd、epoll（水平觸發）、select／pselect、rt_sigtimedwait、SIGPIPE 處理器、dup 標準輸出、getsockopt。 */
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

static volatile int pipe_hits = 0;
static void on_pipe(int s) { (void)s; pipe_hits++; }

int main(void) {
    fflush(stdout);
    /* 1) eventfd：寫 5 再寫 7，讀到 12；空的時候非阻塞回 EAGAIN */
    int ev = eventfd(0, EFD_NONBLOCK);
    uint64_t v = 5;
    write(ev, &v, 8);
    v = 7;
    write(ev, &v, 8);
    uint64_t got = 0;
    read(ev, &got, 8);
    printf("eventfd got=%llu\n", (unsigned long long)got);
    int r = read(ev, &got, 8);
    printf("eventfd empty r=%d eagain=%d\n", r, errno == EAGAIN);
    close(ev);

    /* 2) epoll：加入管道的讀端；空的時候 timeout 0 回 0；寫入後回 1 */
    int p[2];
    pipe(p);
    int ep = epoll_create1(0);
    struct epoll_event e = { .events = EPOLLIN, .data.fd = p[0] };
    printf("epoll_ctl add=%d\n", epoll_ctl(ep, EPOLL_CTL_ADD, p[0], &e));
    struct epoll_event out[4];
    printf("epoll empty=%d\n", epoll_wait(ep, out, 4, 0));
    write(p[1], "hi", 2);
    int n = epoll_wait(ep, out, 4, 100);
    printf("epoll ready=%d fd=%d\n", n, n > 0 ? out[0].data.fd : -1);
    printf("epoll_ctl add dup=%d eexist=%d\n", epoll_ctl(ep, EPOLL_CTL_ADD, p[0], &e), errno == EEXIST);
    printf("epoll_ctl del=%d\n", epoll_ctl(ep, EPOLL_CTL_DEL, p[0], NULL));
    printf("epoll after del=%d\n", epoll_wait(ep, out, 4, 0));
    close(ep);

    /* 3) select：讀端有資料；timeout 之後回 0 */
    fd_set rs;
    FD_ZERO(&rs);
    FD_SET(p[0], &rs);
    struct timeval tv = { 0, 0 };
    int sr = select(p[0] + 1, &rs, NULL, NULL, &tv);
    printf("select ready=%d isset=%d\n", sr, FD_ISSET(p[0], &rs));
    char b[4];
    read(p[0], b, 2);
    FD_ZERO(&rs);
    FD_SET(p[0], &rs);
    tv.tv_sec = 0; tv.tv_usec = 30000;
    sr = select(p[0] + 1, &rs, NULL, NULL, &tv);
    printf("select timeout=%d\n", sr);
    /* pselect 用 timespec，寫端的 POLLOUT 立刻就緒 */
    fd_set ws;
    FD_ZERO(&ws);
    FD_SET(p[1], &ws);
    struct timespec ts = { 0, 1000000 };
    sr = pselect(p[1] + 1, NULL, &ws, NULL, &ts, NULL);
    printf("pselect writable=%d\n", sr);

    /* 4) rt_sigtimedwait：阻塞 SIGUSR1，自己送出，等它 */
    sigset_t set;
    sigemptyset(&set);
    sigaddset(&set, SIGUSR1);
    sigprocmask(SIG_BLOCK, &set, NULL);
    raise(SIGUSR1);
    siginfo_t info;
    struct timespec zero = { 0, 0 };
    int sig = sigtimedwait(&set, &info, &zero);
    printf("sigtimedwait sig=%d code=%d\n", sig, info.si_code);
    struct timespec tmo = { 0, 20000000 };
    sig = sigtimedwait(&set, &info, &tmo);
    printf("sigtimedwait timeout=%d errno_eagain=%d\n", sig, errno == EAGAIN);
    sigprocmask(SIG_UNBLOCK, &set, NULL);

    /* 5) SIGPIPE 有處理器：寫入沒有讀者的管道回 EPIPE，處理器執行一次 */
    int q[2];
    pipe(q);
    signal(SIGPIPE, on_pipe);
    close(q[0]);
    int w = write(q[1], "x", 1);
    printf("sigpipe write=%d hits=%d eh=%d\n", w, pipe_hits, errno == EPIPE);

    /* 6) dup 標準輸出：寫入新 fd 就是寫到 stdout */
    int d1 = dup(1);
    write(d1, "via dup1\n", 9);
    close(d1);

    /* 7) socketpair 的 getsockopt SO_TYPE（SOCK_STREAM＝1） */
    int sv[2];
    socketpair(AF_UNIX, SOCK_STREAM, 0, sv);
    int ty = -1; socklen_t tl = sizeof ty;
    getsockopt(sv[0], SOL_SOCKET, SO_TYPE, &ty, &tl);
    printf("so_type=%d len=%d\n", ty, (int)tl);
    printf("done\n");
    return 0;
}
