/* G3-3：socketpair（AF_UNIX stream）兩個執行緒來回傳 5 輪，每次都會阻塞等對方。結果由主執行緒印。 */
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int sv1;

static void *peer(void *arg) {
    (void)arg;
    char buf[32];
    for (int i = 0; i < 5; i++) {
        ssize_t n = recv(sv1, buf, sizeof buf - 1, 0);
        if (n <= 0) break;
        buf[n] = 0;
        char out[32];
        int m = snprintf(out, sizeof out, "pong%d<%s", i, buf);
        send(sv1, out, m, 0);
    }
    return NULL;
}

int main(void) {
    int sv[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) != 0) { printf("socketpair failed\n"); return 1; }
    sv1 = sv[1];
    pthread_t t;
    pthread_create(&t, NULL, peer, NULL);
    for (int i = 0; i < 5; i++) {
        char msg[32];
        int m = snprintf(msg, sizeof msg, "ping%d", i);
        send(sv[0], msg, m, 0);
        char buf[64];
        ssize_t n = recv(sv[0], buf, sizeof buf - 1, 0);
        buf[n > 0 ? n : 0] = 0;
        printf("round %d: %s\n", i, buf);
    }
    pthread_join(t, NULL);
    /* 關閉對端後，剩下的一端讀到 EOF */
    close(sv[1]);
    char z[4];
    printf("eof=%zd\n", recv(sv[0], z, sizeof z, 0));
    close(sv[0]);
    return 0;
}
