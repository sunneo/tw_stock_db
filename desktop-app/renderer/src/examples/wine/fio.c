#include <stdio.h>
#include <ctype.h>
#include <windows.h>
int main(void){
  char cwd[260]; GetCurrentDirectoryA(260, cwd);
  FILE *f = fopen("in.txt","rb"); if(!f){ printf("no in.txt cwd=%s\n", cwd); return 2; }
  char b[256]; size_t n = fread(b,1,255,f); fclose(f);
  for(size_t i=0;i<n;i++) b[i]=toupper((unsigned char)b[i]);
  FILE *o = fopen("out.txt","wb"); fwrite(b,1,n,o); fclose(o);
  printf("cwd=%s n=%d\n", cwd, (int)n); return 0; }
