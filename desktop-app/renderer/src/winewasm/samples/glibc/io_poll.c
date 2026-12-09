/* G3-3：poll 等待（含 timeout 的虛擬時間）、多 fd 等待、被另一個執行緒喚醒。只有主執行緒印字。 */
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <unistd.h>
#include <time.h>

static int wfd;

static void *late_writer(void *arg) {
    (void)arg;
    struct timespec ts = { 0, 20 * 1000 * 1000 };
    nanosleep(&ts, NULL);
    write(wfd, "go", 2);
    return NULL;
}

int main(void) {
    int a[2], b[2];
    pipe(a); pipe(b);
    /* 1) 沒有資料，timeout 50ms：回 0 */
    struct pollfd pf = { a[0], POLLIN, 0 };
    int r = poll(&pf, 1, 50);
    printf("timeout r=%d revents=%d\n", r, pf.revents);
    /* 2) 另一個執行緒 20ms 後寫入，poll 無限等待會醒來 */
    wfd = b[1];
    pthread_t t;
    pthread_create(&t, NULL, late_writer, NULL);
    struct pollfd fds[2] = { { a[0], POLLIN, 0 }, { b[0], POLLIN, 0 } };
    r = poll(fds, 2, -1);
    printf("woke r=%d a=%d b=%d\n", r, fds[0].revents, fds[1].revents);
    pthread_join(t, NULL);
    char buf[4] = {0};
    read(b[0], buf, 2);
    printf("got=%s\n", buf);
    /* 3) 寫端有空間：POLLOUT 立刻就緒 */
    struct pollfd wp = { a[1], POLLOUT, 0 };
    r = poll(&wp, 1, 0);
    printf("pollout r=%d out=%d\n", r, (wp.revents & POLLOUT) != 0);
    /* 4) 關閉寫端後 POLLHUP */
    close(a[1]);
    struct pollfd hp = { a[0], POLLIN, 0 };
    r = poll(&hp, 1, 0);
    printf("hup r=%d hup=%d\n", r, (hp.revents & POLLHUP) != 0);
    close(a[0]); close(b[0]); close(b[1]);
    return 0;
}
