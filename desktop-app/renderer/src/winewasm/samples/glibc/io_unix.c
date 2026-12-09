/* G3-3b-2：AF_UNIX（抽象名稱，不建立檔案）listen／accept／connect 搭配伺服器執行緒、dgram 訊息邊界與截斷、
   SCM_RIGHTS 傳管道讀端、shutdown(SHUT_WR)、非阻塞 accept 的 EAGAIN、對端關閉後 EPIPE、getsockname／getpeername。 */
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static int lsock;
static char srv_got[32];
static int srv_n;

static void *server(void *arg) {
    (void)arg;
    int c = accept(lsock, NULL, NULL);
    srv_n = (int)recv(c, srv_got, sizeof srv_got - 1, 0);
    if (srv_n < 0) srv_n = 0;
    srv_got[srv_n] = 0;
    send(c, "world", 5, 0);
    close(c);
    return NULL;
}

static socklen_t mkaddr(struct sockaddr_un *a, const char *name) {
    memset(a, 0, sizeof *a);
    a->sun_family = AF_UNIX;
    size_t n = strlen(name);
    memcpy(a->sun_path + 1, name, n);   /* 抽象名稱：第一個位元組是 NUL */
    return (socklen_t)(offsetof(struct sockaddr_un, sun_path) + 1 + n);
}

int main(void) {
    /* 1) dgram socketpair：每筆訊息保留邊界；太短的 recv 截斷 */
    int dg[2];
    socketpair(AF_UNIX, SOCK_DGRAM, 0, dg);
    send(dg[0], "one", 3, 0);
    send(dg[0], "twotwo", 6, 0);
    char b[16];
    int n1 = (int)recv(dg[1], b, sizeof b - 1, 0); b[n1] = 0;
    printf("dgram1 n=%d %s\n", n1, b);
    int n2 = (int)recv(dg[1], b, sizeof b - 1, 0); b[n2] = 0;
    printf("dgram2 n=%d %s\n", n2, b);
    send(dg[0], "abcdef", 6, 0);
    int n3 = (int)recv(dg[1], b, 3, 0);
    printf("dgram trunc n=%d\n", n3);

    /* 2) SCM_RIGHTS：把管道的讀端送過 socketpair，對方收到新的 fd 並能讀到資料 */
    int sp[2];
    socketpair(AF_UNIX, SOCK_STREAM, 0, sp);
    int pp[2];
    pipe(pp);
    struct msghdr m;
    struct iovec iov;
    char payload = 'F';
    char cbuf[CMSG_SPACE(sizeof(int))];
    memset(&m, 0, sizeof m);
    iov.iov_base = &payload; iov.iov_len = 1;
    m.msg_iov = &iov; m.msg_iovlen = 1;
    m.msg_control = cbuf; m.msg_controllen = sizeof cbuf;
    struct cmsghdr *c = CMSG_FIRSTHDR(&m);
    c->cmsg_level = SOL_SOCKET; c->cmsg_type = SCM_RIGHTS; c->cmsg_len = CMSG_LEN(sizeof(int));
    *(int *)CMSG_DATA(c) = pp[0];
    printf("sendmsg=%d\n", (int)sendmsg(sp[0], &m, 0));
    char rb = 0;
    struct msghdr rm;
    struct iovec riov;
    char rcb[CMSG_SPACE(sizeof(int))];
    memset(&rm, 0, sizeof rm);
    riov.iov_base = &rb; riov.iov_len = 1;
    rm.msg_iov = &riov; rm.msg_iovlen = 1;
    rm.msg_control = rcb; rm.msg_controllen = sizeof rcb;
    printf("recvmsg=%d payload=%c\n", (int)recvmsg(sp[1], &rm, 0), rb);
    struct cmsghdr *rc = CMSG_FIRSTHDR(&rm);
    int rfd = -1;
    if (rc && rc->cmsg_level == SOL_SOCKET && rc->cmsg_type == SCM_RIGHTS) rfd = *(int *)CMSG_DATA(rc);
    write(pp[1], "via-fd", 6);
    char g[8] = {0};
    int gn = (int)read(rfd, g, 6);
    g[gn > 0 ? gn : 0] = 0;
    printf("received fd read=%d %s\n", gn, g);

    /* 3) shutdown(SHUT_WR)：對方先讀到剩下的資料，再讀到 EOF */
    int s2[2];
    socketpair(AF_UNIX, SOCK_STREAM, 0, s2);
    send(s2[0], "bye", 3, 0);
    shutdown(s2[0], SHUT_WR);
    char z[8];
    int zn = (int)recv(s2[1], z, sizeof z, 0);
    printf("before eof=%d\n", zn);
    zn = (int)recv(s2[1], z, sizeof z, 0);
    printf("eof=%d\n", zn);

    /* 4) listen／accept（伺服器執行緒）／connect，雙向傳資料 */
    lsock = socket(AF_UNIX, SOCK_STREAM, 0);
    struct sockaddr_un a;
    socklen_t al = mkaddr(&a, "wine-io-test");
    printf("bind=%d\n", bind(lsock, (struct sockaddr *)&a, al));
    printf("listen=%d\n", listen(lsock, 4));
    pthread_t t;
    pthread_create(&t, NULL, server, NULL);
    int cl = socket(AF_UNIX, SOCK_STREAM, 0);
    printf("connect=%d\n", connect(cl, (struct sockaddr *)&a, al));
    send(cl, "hello", 5, 0);
    char r[16] = {0};
    int rn = (int)recv(cl, r, sizeof r - 1, 0);
    pthread_join(t, NULL);
    printf("server got=%s(%d) client got=%s(%d)\n", srv_got, srv_n, r, rn);
    struct sockaddr_un nm;
    socklen_t nl = sizeof nm;
    getsockname(lsock, (struct sockaddr *)&nm, &nl);
    printf("getsockname len=%d family=%d\n", (int)nl, nm.sun_family);
    nl = sizeof nm;
    getpeername(cl, (struct sockaddr *)&nm, &nl);
    printf("getpeername len=%d\n", (int)nl);

    /* 5) 非阻塞 accept 沒有連線 → EAGAIN；沒有連線的 connect → ECONNREFUSED */
    int nb = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK, 0);
    struct sockaddr_un a2;
    socklen_t al2 = mkaddr(&a2, "wine-io-two");
    bind(nb, (struct sockaddr *)&a2, al2);
    listen(nb, 2);
    int acc = accept(nb, NULL, NULL);
    printf("accept nonblock=%d eagain=%d\n", acc, errno == EAGAIN);
    int bad = socket(AF_UNIX, SOCK_STREAM, 0);
    struct sockaddr_un a3;
    socklen_t al3 = mkaddr(&a3, "wine-io-none");
    int cr = connect(bad, (struct sockaddr *)&a3, al3);
    printf("refused=%d econnrefused=%d\n", cr, errno == ECONNREFUSED);

    /* 6) 對端已關閉：寫入回 EPIPE（SIGPIPE 忽略） */
    signal(SIGPIPE, SIG_IGN);
    int e1[2];
    socketpair(AF_UNIX, SOCK_STREAM, 0, e1);
    close(e1[1]);
    int ew = (int)send(e1[0], "x", 1, 0);
    printf("epipe=%d eh=%d\n", ew, errno == EPIPE);
    printf("done\n");
    return 0;
}
