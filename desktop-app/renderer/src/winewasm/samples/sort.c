/* 排序：從 stdin 讀入以空白分隔的有號整數（最多 4096 位元組的文字），用 brk 配置陣列，
 * 遞迴快速排序（Hoare 分割），每個數一行輸出。最後印 count=…。結束碼＝筆數（最多 255）。 */
#include "nolibc.h"

static char text[4096];

static int *arr;

static void qsort_rec(int lo, int hi) {
  int i = lo, j = hi, pivot;
  if (lo >= hi) return;
  pivot = arr[(lo + hi) / 2];
  while (i <= j) {
    while (arr[i] < pivot) i++;
    while (arr[j] > pivot) j--;
    if (i <= j) {
      int t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
      i++;
      j--;
    }
  }
  qsort_rec(lo, j);
  qsort_rec(i, hi);
}

static void put_all(int count) {
  int k;
  for (k = 0; k < count; k++) put_int(arr[k]);
  put_str("count=");
  put_int(count);
}

int main_body(int argc, char **argv) {
  int n, i, count = 0, neg, v, in_num = 0;
  (void)argc; (void)argv;
  n = read_all(text, sizeof text);
  /* 先數有幾個數字，再用 brk 配置陣列 */
  {
    int nums = 0;
    for (i = 0; i < n; i++) {
      int isd = (text[i] >= '0' && text[i] <= '9');
      if (isd && !in_num) nums++;
      in_num = isd;
    }
    in_num = 0;
    {
      int base = sys_brk(0);
      int want = base + (nums + 1) * 4;
      if (sys_brk(want) != want) { put_str("brk failed\n"); return 2; }
      arr = (int *)base;
    }
  }
  /* 解析：可有負號 */
  neg = 0; v = 0;
  for (i = 0; i <= n; i++) {
    char c = i < n ? text[i] : ' ';
    if (c >= '0' && c <= '9') {
      v = v * 10 + (c - '0');
      in_num = 1;
    } else {
      if (c == '-' && !in_num && i + 1 < n && text[i + 1] >= '0' && text[i + 1] <= '9') {
        neg = 1;
      } else if (in_num) {
        arr[count++] = neg ? -v : v;
        v = 0;
        neg = 0;
        in_num = 0;
      } else {
        neg = 0;
      }
    }
  }
  if (count > 1) qsort_rec(0, count - 1);
  put_all(count);
  return count > 255 ? 255 : count;
}
