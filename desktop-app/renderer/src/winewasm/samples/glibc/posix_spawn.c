/* G4-M4：glibc 的 posix_spawn（clone＋CLONE_VM＋CLONE_VFORK）。
   成功的情況：子行程 exec glibc/dyn_hello.elf，父行程 waitpid 取得結束碼。
   失敗的情況：路徑不存在，子行程 execve 失敗，errno 經由（vfork 語意下）共享的堆疊寫回父行程，posix_spawn 必須回 ENOENT。 */
#include <errno.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

int main(void) {
    fflush(stdout);
    pid_t p = -1;
    char *av[] = { "spawned", "arg", NULL };
    int r = posix_spawn(&p, "glibc/dyn_hello.elf", NULL, NULL, av, environ);
    printf("spawn ok: r=%d pid_ok=%d\n", r, p > 0);
    fflush(stdout);
    int st = 0;
    pid_t w;
    do { w = waitpid(p, &st, 0); } while (w < 0 && errno == EINTR);
    printf("spawned child: waited=%d exited=%d code=%d\n", w == p, WIFEXITED(st), WEXITSTATUS(st));
    fflush(stdout);

    pid_t q = -1;
    r = posix_spawn(&q, "glibc/no_such_prog.elf", NULL, NULL, av, environ);
    printf("missing spawn: r=%d enoent=%d\n", r, r == ENOENT);
    fflush(stdout);
    return 0;
}
