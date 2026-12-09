/* filecat：把 argv[1] 指的檔案原樣印到 stdout。用 lseek 先量大小，讀完後核對位元組數。
 * 找不到或讀不了：訊息印到 stderr，回傳 1。 */
#include "nolibc.h"

#define SYS_open 5
#define SYS_close 6
#define SYS_lseek 19
#define O_RDONLY 0
#define SEEK_SET 0
#define SEEK_END 2

static void err_str(const char *s) { sys_write(2, s, slen(s)); }

int main_body(int argc, char **argv) {
  char buf[1024];
  if (argc < 2) { err_str("usage: filecat FILE\n"); return 2; }
  int fd = sys_call3(SYS_open, (int)argv[1], O_RDONLY, 0);
  if (fd < 0) { err_str("filecat: cannot open\n"); return 1; }
  int size = sys_call3(SYS_lseek, fd, 0, SEEK_END);
  if (size < 0 || sys_call3(SYS_lseek, fd, 0, SEEK_SET) != 0) { err_str("filecat: seek failed\n"); return 1; }
  int total = 0;
  for (;;) {
    int r = sys_read(fd, buf, sizeof buf);
    if (r < 0) { err_str("filecat: read failed\n"); return 1; }
    if (r == 0) break;
    sys_write(1, buf, r);
    total += r;
  }
  sys_call3(SYS_close, fd, 0, 0);
  if (total != size) { err_str("filecat: size mismatch\n"); return 3; }
  return 0;
}
