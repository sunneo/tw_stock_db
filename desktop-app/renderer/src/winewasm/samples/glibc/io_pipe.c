/* G3-3：管道在兩個執行緒之間傳資料。讀端會阻塞（沒資料就讓出執行緒），寫端關閉後讀到 EOF。只有主執行緒印字。 */
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int wfd;

static void *writer(void *arg) {
    (void)arg;
    char msg[32];
    for (int i = 0; i < 4; i++) {
        int n = snprintf(msg, sizeof msg, "msg %d;", i);
        write(wfd, msg, n);
    }
    close(wfd);
    return NULL;
}

int main(void) {
    int p[2];
    if (pipe(p) != 0) { printf("pipe failed\n"); return 1; }
    wfd = p[1];
    pthread_t t;
    pthread_create(&t, NULL, writer, NULL);
    char buf[256];
    size_t total = 0;
    int chunks = 0;
    for (;;) {
        ssize_t n = read(p[0], buf + total, sizeof buf - total - 1);
        if (n == 0) break;          /* EOF：寫端都關了 */
        if (n < 0) { printf("read error\n"); return 2; }
        total += (size_t)n;
        chunks++;
    }
    buf[total] = 0;
    pthread_join(t, NULL);
    printf("total=%zu\n", total);
    printf("text=%s\n", buf);
    printf("eof seen=%d\n", chunks > 0);
    close(p[0]);
    return 0;
}
