#include <stdio.h>
int main(int argc, char **argv) {
  printf("hello %d args\n", argc);
  for (int i = 1; i < argc; i++) printf("arg[%d]=%s\n", i, argv[i]);
  return argc & 0x7f;
}
