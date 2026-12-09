/* 里程碑 3 的連線測試：launcher 先 fork 出 wineserver -f，再 fork 出 client；等 client 結束，印出它的結束碼。
 * 客體內的路徑：/home/user/wineserver-static、/home/user/client（由快照放進客體檔案系統）。 */
#include <stdio.h>
#include <unistd.h>
#include <sys/wait.h>

static char *ev[] = { "HOME=/home/user", "WINEPREFIX=/home/user/wineprefix", "WINEDEBUG=-all", 0 };

int main(void) {
  pid_t s = fork();
  if (s == 0) {
    char *av[] = { "wineserver", "-f", 0 };
    execve("/home/user/wineserver-static", av, ev);
    _exit(127);
  }
  pid_t c = fork();
  if (c == 0) {
    char *av[] = { "client", 0 };
    execve("/home/user/client", av, ev);
    _exit(127);
  }
  int st = 0;
  waitpid(c, &st, 0);
  printf("launcher: client exit %d\n", WEXITSTATUS(st));
  return WEXITSTATUS(st);
}
