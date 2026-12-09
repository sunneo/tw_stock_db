#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* glibc 靜態 i386 樣本：malloc／free、qsort（比較函式經由函式指標）、atoi、strcat／strlen／strcmp／strdup。 */
static int cmp_int(const void *a, const void *b) {
  int x = *(const int *)a, y = *(const int *)b;
  return (x > y) - (x < y);
}

int main(int argc, char **argv) {
  int n = argc - 1;
  int *v = malloc(sizeof(int) * (n ? n : 1));
  if (!v) return 2;
  for (int i = 0; i < n; i++) v[i] = atoi(argv[i + 1]);
  qsort(v, n, sizeof(int), cmp_int);
  long sum = 0;
  for (int i = 0; i < n; i++) { printf("%d\n", v[i]); sum += v[i]; }
  printf("n=%d sum=%ld\n", n, sum);

  char *buf = malloc(256);
  if (!buf) return 3;
  buf[0] = 0;
  for (int i = 1; i < argc; i++) { strcat(buf, argv[i]); strcat(buf, ","); }
  printf("len=%zu cat=%s\n", strlen(buf), buf);
  char *dup = strdup(buf);
  printf("cmp=%d\n", strcmp(dup, buf));
  free(dup);
  free(buf);
  free(v);
  return 0;
}
