/* Host-side test of dsound_shim.c with a clock and a file we control.
 * gcc -O1 -w -o t.exe dsound_shim.test.c && t.exe
 * Guest sound = running frame number, so every replay or hole shows. */
#define __declspec(x)
#define GetTickCount m_tick
#define NtWriteFile m_write
#define NtCreateFile m_create
#define NtClose m_close
#define GetProcessHeap m_heap
#define HeapAlloc m_alloc
#define HeapFree m_free
#define InitializeCriticalSection m_csi
#define EnterCriticalSection m_cse
#define LeaveCriticalSection m_csl
#define DllMain shim_DllMain
#include "dsound_shim.c"
#undef NULL
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static DWORD T; static int depth, inWrite; static void (*onWrite)(void);
static unsigned out[1<<22]; static int nout, ends, want, isHdr=1;
DWORD m_tick(void){return T;} void*m_heap(void){return (void*)1;} LONG m_close(void*h){return 0;}
void*m_alloc(void*h,DWORD f,DWORD n){return calloc(1,n);} BOOL m_free(void*h,DWORD f,void*p){return 1;}
void m_csi(void*p){} void m_cse(void*p){depth++;} void m_csl(void*p){depth--;}
LONG m_create(HANDLE*h,DWORD a,void*b,void*c,void*d,DWORD e,DWORD f,DWORD g,DWORD i,void*j,DWORD k){*h=(void*)2;return 0;}
LONG m_write(HANDLE h,void*a,void*b,void*c,void*io,const void*p,DWORD n,void*x,void*y){
  if(onWrite && !inWrite && depth==0){ inWrite=1; onWrite(); inWrite=0; } /* another thread can run here only outside the lock */
  if(isHdr){ want=((DWORD*)p)[3]; if(want) isHdr=0; else ends++; } else { memcpy(out+nout,p,n); nout+=n/4; isHdr=1; }
  return 0;
}
static int bad; static unsigned src;
#define V(b,i,T_) ((HRESULT (WINAPI*)T_)(b)->vt[i])
#define GETPOS(b,p) V(b,4,(Buffer*,DWORD*,DWORD*))(b,p,0)
#define PLAY(b,f) V(b,12,(Buffer*,DWORD,DWORD,DWORD))(b,0,0,f)
#define SETPOS(b,p) V(b,13,(Buffer*,DWORD))(b,p)
static void fill(Buffer*b,DWORD off,DWORD n){ void*p,*q=0; DWORD x,y=0,i;
  V(b,11,(Buffer*,DWORD,DWORD,void**,DWORD*,void**,DWORD*,DWORD))(b,off,n,&p,&x,&q,&y,0);
  for(i=0;i<x/4;i++) ((unsigned*)p)[i]=++src; for(i=0;i<y/4;i++) ((unsigned*)q)[i]=++src;
  V(b,19,(Buffer*,void*,DWORD,void*,DWORD))(b,p,x,q,y); }
static Buffer*start(DWORD size){ nout=ends=0; src=0; T=1000; onWrite=0; Buffer*b=new_buffer(size,0,0); b->rate=44100; return b; }
static int maxHoles;
static void seq(const char*name,int minFrames){ int i,back=0,hole=0,lost=0; unsigned m=0;
  for(i=0;i<nout;i++){ if(out[i]<=m) back++; else { if(out[i]!=m+1){ hole++; lost+=out[i]-m-1; } m=out[i]; } }
  int ok=!back&&hole<=maxHoles&&nout>=minFrames; if(!ok) bad++;
  printf("%s %s: %d frames, %d replayed, %d holes (%d frames)\n",ok?"ok  ":"FAIL",name,nout,back,hole,lost); }
static void eq(const char*name,int got,int exp){ int ok=got==exp; if(!ok) bad++; printf("%s %s: %d (want %d)\n",ok?"ok  ":"FAIL",name,got,exp); }
/* refill-behind stream: poll every step ms, refill up to the cursor every other poll */
static void stream(Buffer*b,DWORD*w,int polls,int step){ DWORD c; int i; for(i=0;i<polls;i++){ T+=step; GETPOS(b,&c); if(i&1){ DWORD n=(c+b->size-*w)%b->size; if(n){ fill(b,*w,n); *w=(*w+n)%b->size; } } } }
static Buffer*rb; static void other(void){ DWORD c; GETPOS(rb,&c); }
int main(void){ Buffer*b; DWORD w,i,c;
  b=start(262144); fill(b,0,262144); PLAY(b,1); w=0; stream(b,&w,200,110); seq("prefilled ring, refilled behind the cursor",44100*21);
  b=start(262144); fill(b,0,262144); rb=b; onWrite=other; PLAY(b,1); w=0; stream(b,&w,60,110); onWrite=0; seq("second thread polls during a send",44100*6);
  b=start(262144); fill(b,0,262144); PLAY(b,1); w=0; stream(b,&w,20,110); T+=1300; stream(b,&w,1,1); stream(b,&w,20,110); maxHoles=1; seq("guest stalls 1.3 s (a skip keeps it in step with the picture)",44100*4);
  b=start(262144); fill(b,0,262144); PLAY(b,1); w=0; stream(b,&w,20,110); T+=2600; stream(b,&w,1,1); stream(b,&w,20,110); seq("guest stalls 2.6 s, longer than the ring",44100*4); maxHoles=0;
  /* Diablo II title: empty ring playing, painted ahead until full, then refilled behind; from the write cursor, or from 0 */
  for(int s=17640;s>=0;s-=17640){ b=start(176400*3); PLAY(b,1); for(w=s;w<b->size-17640+s;w+=17640){ T+=2; fill(b,w%b->size,17640); }
    for(i=0;i<120;i++){ T+=100; GETPOS(b,&c); c-=c%17640; while(w%b->size!=c){ fill(b,w%b->size,17640); w+=17640; } }
    maxHoles=!s; /* from 0: the cursor is already past the first few ms, as on a real card */
    seq(s?"painted ahead from the write cursor":"painted ahead from 0",44100*12); maxHoles=0; }
  b=start(262144); fill(b,0,262144); PLAY(b,1); w=0; stream(b,&w,20,110); PLAY(b,1); stream(b,&w,20,110); seq("Play again while looping",44100*4);
  b=start(4000); fill(b,0,4000); PLAY(b,0); T+=500; PLAY(b,0); eq("one-shot played again after it ended: frames",nout,2000);
  b=start(40000); fill(b,0,40000); PLAY(b,0); T+=50; SETPOS(b,0); PLAY(b,0); eq("one-shot restarted while it sounds: frames",nout,20000);
  b=start(4000); fill(b,0,4000); PLAY(b,0); T+=500; SETPOS(b,0); PLAY(b,0); eq("one-shot rewound after it ended: frames",nout,2000);
  printf(bad?"FAILED %d\n":"PASS\n",bad); return bad!=0; }
