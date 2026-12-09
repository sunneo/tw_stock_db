/* 里程碑 3 的連線測試：找 /tmp/.wine-0 底下名稱以 server- 開頭的目錄（wineserver 建立的），裡面的 socket 用 AF_UNIX 連上去。
 * 成功印出 connected 並回 0；找不到或連不上回非 0。重試之間用 nanosleep 讓出時間（虛擬時鐘）。 */
#include <stdio.h>
#include <string.h>
#include <dirent.h>
#include <time.h>
#include <unistd.h>
#include <sys/socket.h>
#include <sys/un.h>

static void pause_ms(long ms) {
  struct timespec ts = { 0, ms * 1000000L };
  nanosleep(&ts, 0);
}

int main(void) {
  char path[256] = { 0 };
  int tries;
  for (tries = 0; tries < 400 && !path[0]; tries++) {
    DIR *d = opendir("/tmp/.wine-0");
    if (d) {
      struct dirent *e;
      while ((e = readdir(d)) != 0) {
        if (strncmp(e->d_name, "server-", 7) == 0)
          snprintf(path, sizeof path, "/tmp/.wine-0/%s/socket", e->d_name);
      }
      closedir(d);
    }
    if (!path[0]) pause_ms(10);
  }
  if (!path[0]) { printf("client: no server directory\n"); return 3; }
  for (tries = 0; tries < 400; tries++) {
    struct sockaddr_un sa;
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) { printf("client: socket failed\n"); return 4; }
    memset(&sa, 0, sizeof sa);
    sa.sun_family = AF_UNIX;
    strncpy(sa.sun_path, path, sizeof sa.sun_path - 1);
    if (connect(fd, (struct sockaddr *)&sa, sizeof sa) == 0) {
      printf("client: connected %s\n", path);
      return 0;
    }
    close(fd);
    pause_ms(10);
  }
  printf("client: connect failed %s\n", path);
  return 5;
}
