#include <stdio.h>
#include <ctype.h>

/* glibc 靜態 i386 樣本：fopen／fseek／ftell／fgetc／fputc／fclose 讀寫檔案。 */
int main(int argc, char **argv) {
  if (argc < 3) return 1;
  FILE *f = fopen(argv[1], "rb");
  if (!f) { printf("open failed\n"); return 2; }
  fseek(f, 0, SEEK_END);
  long size = ftell(f);
  fseek(f, 0, SEEK_SET);
  printf("size=%ld\n", size);
  FILE *o = fopen(argv[2], "wb");
  if (!o) { printf("create failed\n"); return 3; }
  int c;
  long lines = 0, bytes = 0;
  while ((c = fgetc(f)) != EOF) {
    bytes++;
    if (c == '\n') lines++;
    fputc(toupper(c), o);
  }
  fclose(f);
  fclose(o);
  printf("bytes=%ld lines=%ld\n", bytes, lines);
  return 0;
}
