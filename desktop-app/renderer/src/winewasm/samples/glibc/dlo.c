#include <stdio.h>
#include <dlfcn.h>

/* G2 樣本：dlopen 一個 .so（路徑由第一個參數給，預設 glibc/libplug.so），dlsym 找函式並呼叫。 */
int main(int argc, char **argv) {
  const char *path = argc > 1 ? argv[1] : "glibc/libplug.so";
  void *h = dlopen(path, RTLD_NOW);
  if (!h) { printf("dlopen failed: %s\n", dlerror()); return 2; }
  int (*sq)(int) = (int (*)(int))dlsym(h, "plug_square");
  if (!sq) { printf("dlsym failed: %s\n", dlerror()); return 3; }
  printf("result=%d\n", sq(argc + 2));
  dlclose(h);
  return 0;
}
