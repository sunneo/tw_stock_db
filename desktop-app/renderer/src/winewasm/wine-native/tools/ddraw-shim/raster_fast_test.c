/* 快速路徑與通用路徑的逐像素比對（本機編譯執行）：
 *   gcc -O2 -o raster_fast_test.exe raster_fast_test.c -lgdi32 -luser32 && ./raster_fast_test.exe */
/* 加參數「檔名」會另外倒出宿主繪製（../../raster_host.js）的比對資料，給 raster_host.test.js 重放。 */
static unsigned long g_flag;
#define RASTER_HOSTFLAG g_flag
#define WHY_HOSTFLAG 0ul
#define GPU_HOSTFLAG 0ul
#define BATCH_HOSTFLAG 0ul /* 整批介面用 raster_host.test.js 測 */
static unsigned long dump_call(unsigned long*p);
#define RASTER_CALL(p) dump_call(p)
#include "ddraw_shim.c"
typedef struct _FILE FILE; FILE*fopen(const char*,const char*); unsigned long long fwrite(const void*,unsigned long long,unsigned long long,FILE*); int fclose(FILE*);
static DWORD g_dump[76]; static int g_dumped;
static unsigned long dump_call(unsigned long*p){ int i; for(i=0;i<76;i++)g_dump[i]=p[i]; g_dumped=1; return 0; }
int printf(const char*,...);
static DWORD seed=12345;
static DWORD rnd(DWORD n){ seed=seed*1103515245u+12345u; return (seed>>8)%n; }
static float rf(float lo,float hi){ return lo+(hi-lo)*(float)rnd(100000)/100000.0f; }
int main(int argc,char**argv){
  FILE*df=argc>1?fopen(argv[1],"wb"):0; int ndump=0;
  static BYTE fb[2][64*64*4],tex[64*64*4]; static float zbufs[2][64*64];
  int it,i,fails=0,used=0; DWORD worst=0; int sel[2][2]={{0,0},{0,0}},whyn[32]={0}; double pxAll[2]={0,0},pxBad[2]={0,0};
  for(it=0;it<20000;it++){
    static Dev d; Surface s,t; RVtx v[3]; int bpp=rnd(2)?16:32, tk=rnd(5), k, diff=0;
    float area; DWORD px0,px1;
    BYTE*p=(BYTE*)&d; for(i=0;i<(int)sizeof(d);i++)p[i]=0;
    p=(BYTE*)&s; for(i=0;i<(int)sizeof(s);i++)p[i]=0; p=(BYTE*)&t; for(i=0;i<(int)sizeof(t);i++)p[i]=0;
    s.w=64; s.h=64; s.bpp=bpp; s.pitch=64*bpp/8;
    t.w=64; t.h=64; t.bpp=(tk==4)?32:16; t.pitch=t.w*t.bpp/8; t.pixels=tex;
    if(tk==2){ t.pff=0x41; t.am=0xF000; t.rm=0x0F00; t.gm=0x00F0; t.bm=0x000F; }
    if(tk==3){ t.pff=0x41; t.am=0x8000; t.rm=0x7C00; t.gm=0x03E0; t.bm=0x001F; }
    if(tk==1){ t.pff=0x40; t.rm=0xF800; t.gm=0x07E0; t.bm=0x001F; }
    for(i=0;i<64*64*4;i++)tex[i]=(BYTE)rnd(256);
    for(i=0;i<64*64*4;i++)fb[0][i]=fb[1][i]=(BYTE)rnd(256);
    for(i=0;i<64*64;i++)zbufs[0][i]=zbufs[1][i]=rf(0,1);
    d.tex[0]=tk?&t:NULL;
    d.tss[0][1]=rnd(4)==0?2:(rnd(3)==0?0:4); d.tss[0][2]=2; d.tss[0][3]=1;
    /* 每 4 次一次：SELECTARG1／2 × 貼圖／頂點／目前色 × 透明度來源全組合 */
    if(it%4==1){ d.tss[0][1]=2+rnd(2); d.tss[0][2]=rnd(3); d.tss[0][3]=rnd(3); }
    d.tss[0][4]=rnd(5); if(d.tss[0][4]==3)d.tss[0][4]=2; d.tss[0][5]=2; d.tss[0][6]=1;
    if(it%4==1){ d.tss[0][4]=rnd(5); d.tss[0][5]=rnd(3); d.tss[0][6]=rnd(3); }
    d.tss[0][12]=1+rnd(5); d.tss[0][15]=rnd(65536)|(rnd(65536)<<16); /* WRAP/MIRROR/CLAMP/BORDER/MIRRORONCE＋邊框色 */ d.tss[0][16]=d.tss[0][17]=rnd(2)?2:1;
    if(rnd(2)){ d.rs[27]=1; k=rnd(4); d.rs[19]=(k==0||k==3)?5:2; d.rs[20]=k==0?6:k==2?1:2; }
    if(rnd(3)==0){ d.rs[7]=1; d.rs[23]=rnd(2)?4:2; d.zw=64; d.zh=64; }
    for(i=0;i<3;i++){ RVtx*q=&v[i]; BYTE*z=(BYTE*)q; int j; for(j=0;j<(int)sizeof(*q);j++)z[j]=0;
      q->ok=1; q->x=rf(-20,84); q->y=rf(-20,84); q->z=rf(0,1); q->iw=rf(0.02f,2.0f); q->c=rnd(65536)|(rnd(65536)<<16);
      if(rnd(4)==0)q->c|=0xFF000000u; q->tu[0]=rf(-1,2); q->tv[0]=rf(-1,2); q->ff=1;
      if(it%3==0)q->sp=(rnd(65536)|(rnd(256)<<16))&0x00FFFFFF; }
    area=(v[1].x-v[0].x)*(v[2].y-v[0].y)-(v[1].y-v[0].y)*(v[2].x-v[0].x);
    if(area>-4&&area<4)continue;
    for(k=0;k<2;k++){ s.pixels=fb[k]; d.zbuf=zbufs[k]; g_fast_off=(k==0); d.px=0;
      if(k==1){ g_why=0; }
      dev_tri_raw(&d,&s,v[0],v[1],v[2]); if(k==0)px0=d.px; else px1=d.px; }
    if(it%4==1){ int c1=d.tss[0][1]==2?d.tss[0][2]:d.tss[0][3]; sel[c1==2][g_why!=0]++; if(g_why)whyn[g_why&31]++; }
    g_fast_off=0; used++;
    if(df&&ndump<1500){ static BYTE fb0[64*64*4]; static float zb0[64*64]; static BYTE fb2[64*64*4]; static float zb2[64*64];
      static DWORD s2; (void)s2;
      /* 重放需要繪製前的畫面與深度：用同一組種子以外的副本，畫面取亂數、深度取亂數 */
      for(i=0;i<64*64*4;i++)fb0[i]=(BYTE)rnd(256); for(i=0;i<64*64;i++)zb0[i]=rf(0,1);
      for(i=0;i<64*64*4;i++)fb2[i]=fb0[i]; for(i=0;i<64*64;i++)zb2[i]=zb0[i];
      s.pixels=fb2; d.zbuf=zb2; g_fast_off=1; dev_tri_raw(&d,&s,v[0],v[1],v[2]); g_fast_off=0;
      g_flag=RASTER_MAGIC; g_dumped=0; s.pixels=fb0; d.zbuf=zb0; dev_tri_raw(&d,&s,v[0],v[1],v[2]); g_flag=0;
      if(g_dumped){ fwrite(g_dump,4,76,df); fwrite(tex,1,sizeof(tex),df); fwrite(zb0,4,64*64,df); fwrite(fb0,1,sizeof(fb0),df); fwrite(fb2,1,sizeof(fb2),df); fwrite(zb2,4,64*64,df); ndump++; } }
    for(i=0;i<64*64;i++){ int ch; DWORD a,b;
      if(bpp==16){ a=((WORD*)fb[0])[i]; b=((WORD*)fb[1])[i];
        { int e1=(int)(a>>11)-(int)(b>>11),e2=(int)((a>>5)&63)-(int)((b>>5)&63),e3=(int)(a&31)-(int)(b&31);
          if(e1<0)e1=-e1; if(e2<0)e2=-e2; if(e3<0)e3=-e3; if(e1>1||e2>2||e3>1)diff++; } }
      else { a=((DWORD*)fb[0])[i]; b=((DWORD*)fb[1])[i];
        for(ch=0;ch<32;ch+=8){ int e=(int)((a>>ch)&255)-(int)((b>>ch)&255); if(e<0)e=-e; if((DWORD)e>worst)worst=e; if(e>3){diff++;break;} } } }
    { int lin=(tk&&d.tss[0][16]==2)?1:0; pxAll[lin]+=px0; pxBad[lin]+=diff; }
    /* 覆蓋必須相同（開深度測試時容許一個像素的捨入）；顏色超出容差的像素（貼圖格交界的捨入）不得超過該三角形的 1% 加 3 個 */
    if(diff>(int)(px0/100)+3||(d.rs[7]?(px0>px1+1||px1>px0+1):px0!=px1)){ if(fails<8)printf("it=%d bpp=%d tk=%d cop=%lu aop=%lu blend=%lu/%lu z=%lu lin=%lu diff=%d px=%lu/%lu\n",it,bpp,tk,d.tss[0][1],d.tss[0][4],d.rs[19],d.rs[20],d.rs[7],d.tss[0][16],diff,px0,px1); fails++; }
  }
  printf("cases=%d fails=%d\n",used,fails);
  printf("point/none: %.0f px, %.4f%% differ; linear: %.0f px, %.4f%% differ\n",pxAll[0],100*pxBad[0]/pxAll[0],pxAll[1],100*pxBad[1]/pxAll[1]);
  printf("select vertex: fast %d fallback %d; select texture: fast %d fallback %d; why8(vertex color + texture alpha)=%d\n",sel[0][0],sel[0][1],sel[1][0],sel[1][1],whyn[8]);
  if(df){ fclose(df); printf("dumped=%d\n",ndump); }
  return fails?1:0; }
