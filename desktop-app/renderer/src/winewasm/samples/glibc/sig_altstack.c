/* G3-2 信號樣本：SA_ONSTACK＋sigaltstack，處理器在替代堆疊上執行；sigaltstack 查詢；返回後 ss_flags 回到 0。 */
#include <signal.h>
#include <stdio.h>
#include <string.h>

static char altbuf[16384];
static volatile int on_alt, ran;

static void h(int sig) {
    char marker;
    ran++;
    on_alt = ((char *)&marker >= altbuf && (char *)&marker < altbuf + sizeof altbuf);
    printf("handler sig=%d on_altstack=%d\n", sig, on_alt);
}

int main(void) {
    struct sigaction sa;
    stack_t ss, cur;

    ss.ss_sp = altbuf;
    ss.ss_size = sizeof altbuf;
    ss.ss_flags = 0;
    if (sigaltstack(&ss, NULL) != 0) return 1;

    memset(&sa, 0, sizeof sa);
    sa.sa_handler = h;
    sa.sa_flags = SA_ONSTACK;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGUSR1, &sa, NULL);

    raise(SIGUSR1);
    printf("ran=%d on_alt=%d\n", ran, on_alt);

    sigaltstack(NULL, &cur);
    printf("ss_flags after=%d size_ok=%d\n", cur.ss_flags, cur.ss_size == sizeof altbuf);

    /* 沒有 SA_ONSTACK：處理器不在替代堆疊上 */
    sa.sa_flags = 0;
    sigaction(SIGUSR1, &sa, NULL);
    raise(SIGUSR1);
    printf("ran=%d on_alt=%d\n", ran, on_alt);

    printf("done\n");
    return 0;
}
