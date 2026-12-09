/* G3-4：fork＋execve。子行程執行另一個 ELF（glibc/dyn_hello，路徑相對於工作目錄 samples/）；
   父行程等它結束並讀取狀態。另一個子行程執行不存在的檔案：execve 回 ENOENT，子行程以 5 結束。 */
#include <errno.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void) {
    fflush(stdout);
    pid_t p = fork();
    if (p == 0) {
        char *av[] = { "hello_child", "exec", "arg", NULL };
        execv("glibc/dyn_hello.elf", av);
        _exit(9);   /* 只有 execv 失敗才會到這裡 */
    }
    int st = 0;
    pid_t w;
    do { w = waitpid(p, &st, 0); } while (w < 0 && errno == EINTR);
    printf("exec child: waited=%d exited=%d code=%d\n", w == p, WIFEXITED(st), WEXITSTATUS(st));
    fflush(stdout);

    pid_t q = fork();
    if (q == 0) {
        execl("glibc/no_such_prog.elf", "no_such", (char *)0);
        _exit(errno == ENOENT ? 5 : 6);
    }
    waitpid(q, &st, 0);
    printf("missing exec: exited=%d code=%d\n", WIFEXITED(st), WEXITSTATUS(st));
    return 0;
}
