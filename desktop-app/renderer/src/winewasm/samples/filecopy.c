/* filecopy：把 argv[1] 複製到 argv[2]（分塊 64 KiB；寫入時處理部分寫入）。stdout 印 "copied N"。
 * 來源打不開：回傳 1，且不建立目的檔。 */
#include "nolibc.h"

#define SYS_open 5
#define SYS_close 6
#define O_RDONLY 0
#define O_WRONLY 1
#define O_CREAT 0100
#define O_TRUNC 01000

static char buf[65536];

static void err_str(const char *s) { sys_write(2, s, slen(s)); }

int main_body(int argc, char **argv) {
  if (argc < 3) { err_str("usage: filecopy SRC DST\n"); return 2; }
  int in = sys_call3(SYS_open, (int)argv[1], O_RDONLY, 0);
  if (in < 0) { err_str("filecopy: cannot open source\n"); return 1; }
  int out = sys_call3(SYS_open, (int)argv[2], O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (out < 0) { err_str("filecopy: cannot create destination\n"); sys_call3(SYS_close, in, 0, 0); return 1; }
  int total = 0;
  for (;;) {
    int r = sys_read(in, buf, sizeof buf);
    if (r < 0) { err_str("filecopy: read failed\n"); return 1; }
    if (r == 0) break;
    int done = 0;
    while (done < r) {
      int w = sys_write(out, buf + done, r - done);
      if (w <= 0) { err_str("filecopy: write failed\n"); return 1; }
      done += w;
    }
    total += r;
  }
  sys_call3(SYS_close, in, 0, 0);
  sys_call3(SYS_close, out, 0, 0);
  put_str("copied ");
  put_int(total);
  return 0;
}
