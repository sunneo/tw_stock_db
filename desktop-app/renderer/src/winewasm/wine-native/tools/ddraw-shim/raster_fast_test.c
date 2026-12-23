/* 快速路徑與通用路徑的逐像素比對（本機編譯執行）：
 *   gcc -O2 -o raster_fast_test.exe raster_fast_test.c -lgdi32 -luser32 && ./raster_fast_test.exe */
#include "ddraw_shim.c"
int printf(const char*,...);
static DWORD seed=12345;
static DWORD rnd(DWORD n){ seed=seed*1103515245u+12345u; return (seed>>8)%n; }
static float rf(float lo,float hi){ return lo+(hi-lo)*(float)rnd(100000)/100000.0f; }
int main(void){
  static BYTE fb[2][64*64*4],tex[64*64*4]; static float zbufs[2][64*64];
  int it,i,fails=0,used=0; DWORD worst=0; double pxAll[2]={0,0},pxBad[2]={0,0};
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
    d.tss[0][4]=rnd(5); if(d.tss[0][4]==3)d.tss[0][4]=2; d.tss[0][5]=2; d.tss[0][6]=1;
    d.tss[0][12]=rnd(2)?1:3; d.tss[0][16]=d.tss[0][17]=rnd(2)?2:1;
    if(rnd(2)){ d.rs[27]=1; k=rnd(3); d.rs[19]=k==0?5:k==1?2:2; d.rs[20]=k==0?6:k==1?2:1; }
    if(rnd(3)==0){ d.rs[7]=1; d.rs[23]=rnd(2)?4:2; d.zw=64; d.zh=64; }
    for(i=0;i<3;i++){ RVtx*q=&v[i]; BYTE*z=(BYTE*)q; int j; for(j=0;j<(int)sizeof(*q);j++)z[j]=0;
      q->ok=1; q->x=rf(-20,84); q->y=rf(-20,84); q->z=rf(0,1); q->c=rnd(65536)|(rnd(65536)<<16);
      if(rnd(4)==0)q->c|=0xFF000000u; q->tu[0]=rf(-1,2); q->tv[0]=rf(-1,2); q->ff=1; }
    area=(v[1].x-v[0].x)*(v[2].y-v[0].y)-(v[1].y-v[0].y)*(v[2].x-v[0].x);
    if(area>-4&&area<4)continue;
    for(k=0;k<2;k++){ s.pixels=fb[k]; d.zbuf=zbufs[k]; g_fast_off=(k==0); d.px=0;
      dev_tri_raw(&d,&s,v[0],v[1],v[2]); if(k==0)px0=d.px; else px1=d.px; }
    g_fast_off=0; used++;
    for(i=0;i<64*64;i++){ int ch; DWORD a,b;
      if(bpp==16){ a=((WORD*)fb[0])[i]; b=((WORD*)fb[1])[i];
        { int e1=(int)(a>>11)-(int)(b>>11),e2=(int)((a>>5)&63)-(int)((b>>5)&63),e3=(int)(a&31)-(int)(b&31);
          if(e1<0)e1=-e1; if(e2<0)e2=-e2; if(e3<0)e3=-e3; if(e1>1||e2>2||e3>1)diff++; } }
      else { a=((DWORD*)fb[0])[i]; b=((DWORD*)fb[1])[i];
        for(ch=0;ch<32;ch+=8){ int e=(int)((a>>ch)&255)-(int)((b>>ch)&255); if(e<0)e=-e; if((DWORD)e>worst)worst=e; if(e>3){diff++;break;} } } }
    { int lin=(tk&&d.tss[0][16]==2)?1:0; pxAll[lin]+=px0; pxBad[lin]+=diff; }
    /* 覆蓋必須完全相同；顏色超出容差的像素（貼圖格交界的捨入）不得超過該三角形的 1% 加 3 個 */
    if(diff>(int)(px0/100)+3||px0!=px1){ if(fails<8)printf("it=%d bpp=%d tk=%d cop=%lu aop=%lu blend=%lu/%lu z=%lu lin=%lu diff=%d px=%lu/%lu\n",it,bpp,tk,d.tss[0][1],d.tss[0][4],d.rs[19],d.rs[20],d.rs[7],d.tss[0][16],diff,px0,px1); fails++; }
  }
  printf("cases=%d fails=%d\n",used,fails);
  printf("point/none: %.0f px, %.4f%% differ; linear: %.0f px, %.4f%% differ\n",pxAll[0],100*pxBad[0]/pxAll[0],pxAll[1],100*pxBad[1]/pxAll[1]);
  return fails?1:0; }
