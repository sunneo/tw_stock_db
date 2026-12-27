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
#define DllMain shim_DllMain
#include "dsound_shim.c"
#undef NULL
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static DWORD T; static int inWrite; static void (*onWrite)(void);
static unsigned out[1<<22]; static int nout, ends, want, isHdr=1;
DWORD m_tick(void){return T;} void*m_heap(void){return (void*)1;} LONG m_close(void*h){return 0;}
void*m_alloc(void*h,DWORD f,DWORD n){return calloc(1,n);} BOOL m_free(void*h,DWORD f,void*p){return 1;}
LONG m_create(HANDLE*h,DWORD a,void*b,void*c,void*d,DWORD e,DWORD f,DWORD g,DWORD i,void*j,DWORD k){*h=(void*)2;return 0;}
LONG m_write(HANDLE h,void*a,void*b,void*c,void*io,const void*p,DWORD n,void*x,void*y){
  if(onWrite && !inWrite){ inWrite=1; onWrite(); inWrite=0; } /* another thread runs at every host write: no lock, claim-before-send must keep spans single */
  { DWORD bytes=((DWORD*)p)[3]; if(!bytes) ends++; else { memcpy(out+nout,(const char*)p+20,bytes); nout+=bytes/4; } }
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
  /* 播放游標不能倒退（用不繞回的絕對位置量）：遊戲用「這次減上次」算要寫多少，倒退一格就會算成幾乎整個環 */
  { unsigned rnd=1; int back=0; DWORD worst=0; for(int it=0;it<400;it++){ DWORD last,cur; b=start(176400); fill(b,0,176400); PLAY(b,1); w=0; GETPOS(b,&cur); last=align_down(b,abs_pos(b));
#define AT() { DWORD x=align_down(b,abs_pos(b)); if((LONG)(x-last)<0){ back++; if(last-x>worst) worst=last-x; } last=x; }
      for(i=0;i<300;i++){ rnd=rnd*1103515245u+12345u; T+=(rnd>>16)%(it%2?37:9)+1; if((rnd>>4)%23==0) T+=300+(rnd>>12)%3000; GETPOS(b,&cur); AT()
        if((rnd>>8)%(it%5+4)==0){ DWORD len=(cur+b->size-w)%b->size; if(len){ fill(b,w,len); w=(w+len)%b->size; } GETPOS(b,&cur); AT() } } }
    if(back) printf("     最多倒退 %u 位元組\n",worst);
    eq("play cursor never goes backwards",back,0); }

  /* FT 開頭故事型：每 16ms poll、以「這次游標減上次」決定 refill 量，中途卡 900ms。
     游標一倒退，差就變成近一整圈，來源被快速吃掉、同一段越播越快（v852）。
     修好後：來源推進約等於經過時間，輸出不重播。 */
  { DWORD last=0, cur=0, wpos=0; int back2=0; unsigned src0;
    b=start(176400); fill(b,0,176400); PLAY(b,1); GETPOS(b,&cur); last=cur; src0=src;
    for(i=0;i<600;i++){ DWORD step=16; T+=16; if(i==200){ T+=900; step+=900; } GETPOS(b,&cur);
      DWORD len=(cur+b->size-last)%b->size; if(step<100 && len>b->size/2) back2++; /* 短間隔卻要補近一整圈＝游標倒退 */
      if(len){ fill(b,wpos,len); wpos=(wpos+len)%b->size; } last=cur; }
    /* 經過 600*16+900=10500ms；來源幀數不該遠超 10.5s*44100（倒退時每圈吃掉近 1 秒來源） */
    eq("FT-like refill: no near-ring delta",back2,0);
    if(src-src0>44100*12){ bad++; printf("FAIL FT-like refill: source advanced %u frames in 10.5s\n",src-src0); }
    else printf("ok   FT-like refill: source advanced %u frames in 10.5s\n",src-src0);
    maxHoles=1; seq("FT-like refill stream (stall hole only)",44100*8); maxHoles=0; }
  /* v860 FT 首次：prefilled guessed cursorMode 先送 LEAD，之後 paint-ahead 改路徑不可重送同一段 */
  { b=start(262144); fill(b,0,262144); PLAY(b,1);
    for(i=0;i<40;i++){ DWORD c2; T+=50; GETPOS(b,&c2); fill(b,(c2+17640)%b->size,17640); }
    maxHoles=2; seq("guessed lead then paint-ahead: no replay",44100*2); maxHoles=0; }
  printf(bad?"FAILED %d\n":"PASS\n",bad); return bad!=0; }
