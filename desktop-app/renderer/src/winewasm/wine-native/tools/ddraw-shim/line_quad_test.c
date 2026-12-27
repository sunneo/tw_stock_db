/* 線與點交給顯示卡時改用兩個三角形，涵蓋的像素要和逐點畫一致（本機編譯執行）：
 *   gcc -O2 -o line_quad_test.exe line_quad_test.c -lgdi32 -luser32 && ./line_quad_test.exe */
static unsigned long g_gpu;
#define RASTER_HOSTFLAG 0ul
#define WHY_HOSTFLAG 0ul
#define BATCH_HOSTFLAG 0ul
#define GPU_HOSTFLAG g_gpu
#define HOST_CALL(op,p) 1ul
#include "ddraw_shim.c"
int printf(const char*,...);
static DWORD seed=777;
static DWORD rnd(DWORD n){ seed=seed*1103515245u+12345u; return (seed>>8)%n; }
int main(void){
  static DWORD fb[2][64*64]; int it,i,k,fails=0; double lines=0; static double K[2][3][4]; static const char*nm[3]={"斜線","水平垂直","單點"};
  for(it=0;it<20000;it++){ static Dev d; Surface s; RVtx v[2]; BYTE*p; int kind; double*T; int whole=it&1,hv=(it%8)/2,bad=0; DWORD col=0xFF000000u|rnd(1u<<24)|1;
    for(p=(BYTE*)&d,i=0;i<(int)sizeof(d);i++)p[i]=0; for(p=(BYTE*)&s,i=0;i<(int)sizeof(s);i++)p[i]=0; for(p=(BYTE*)v,i=0;i<(int)sizeof(v);i++)p[i]=0;
    s.w=64; s.h=64; s.bpp=32; s.pitch=256; d.tss[0][1]=1;
    for(i=0;i<2;i++){ v[i].ok=1; v[i].c=col; v[i].ff=1; v[i].x=(float)(int)rnd(80)-8; v[i].y=(float)(int)rnd(80)-8; if(!whole){ v[i].x+=rnd(100)/100.0f; v[i].y+=rnd(100)/100.0f; } }
    if(hv==1)v[1].y=v[0].y; if(hv==2)v[1].x=v[0].x; if(hv==3&&it%16<2)v[1]=v[0];
    kind=hv==1||hv==2?1:(hv==3&&it%16<2)?2:0; if(hv==3&&it%16<8)v[1]=v[0],kind=2; T=K[whole][kind];
    for(i=0;i<64*64;i++)fb[0][i]=fb[1][i]=0;
    for(k=0;k<2;k++){ s.pixels=(BYTE*)fb[k]; g_gpu=k?FLUSH_MAGIC:0; dev_line_raw(&d,&s,v[0],v[1]); }
    for(i=0;i<64*64;i++){ int A=fb[0][i]!=0,B=fb[1][i]!=0; T[1]+=A; if(A!=B){ int x=i&63,y=i>>6; bad++; T[2]++;
        /* 四捨五入邊界允許差一格：旁邊一定要有另一份的點 */
        { int ok=0,j; for(j=0;j<9;j++){ int X=x+j%3-1,Y=y+j/3-1; if(X<0||Y<0||X>63||Y>63){ ok=1; continue; } if(fb[A?1:0][Y*64+X])ok=1; } if(!ok)fails++; } } }
    if(kind==2&&bad&&v[0].x>=0&&v[0].y>=0)fails++; /* 舊寫法把 -1～0 之間的點誤算成第 0 格 */
    lines++; T[0]++; if(!bad)T[3]++; }
  for(i=0;i<2;i++)for(k=0;k<3;k++){ double*T=K[i][k]; printf("%s座標 %s：%.0f 條，完全相同 %.1f%%，不同的點 %.2f%%\n",i?"整數":"小數",nm[k],T[0],T[3]*100/T[0],T[2]*100/T[1]); }
  printf("%s：不合格 %d\n",fails?"失敗":"通過",fails);
  return fails!=0; }
