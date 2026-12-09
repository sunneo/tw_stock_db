/* G3-2 信號樣本：SIGALRM（alarm）與 setitimer(ITIMER_REAL)，用 pause 等待。
 * 在執行環境中是虛擬時間（沒有任何執行緒可跑時時間直接前進到計時器），WSL 上是真的等。輸出不含時間值。 */
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <unistd.h>

static volatile int fired;

static void h(int sig) { (void)sig; fired++; }

int main(void) {
    struct sigaction sa;
    struct itimerval it;

    memset(&sa, 0, sizeof sa);
    sa.sa_handler = h;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGALRM, &sa, NULL);

    alarm(1);
    while (!fired) pause();
    printf("alarm fired=%d\n", fired);

    it.it_interval.tv_sec = 0;
    it.it_interval.tv_usec = 0;
    it.it_value.tv_sec = 0;
    it.it_value.tv_usec = 50000;
    setitimer(ITIMER_REAL, &it, NULL);
    pause();
    printf("itimer fired=%d\n", fired);

    printf("done\n");
    return 0;
}
