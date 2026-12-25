/* Direct3D 8／9 畫面測試：每個場景畫完用 GetBackBuffer＋LockRect 讀回，寫成 sNN.raw（320x240 BGRA），供顯示卡與軟體兩種畫法比對。
 * 建置：python build_scene_test.py <輸出資料夾>（同一份原始碼，-DV8 建 8 版）。比對：python cmp_scenes.py <甲> <乙> */
#include <windows.h>
#define W 320
#define H 240
typedef void*Obj;
#define VT(o) (*(void***)(o))
#ifdef V8
enum{ CREATEDEV=15,PRESENT=15,BACKBUF=16,CTEX=20,CVB=23,CIB=24,SETRT=31,GETRT=32,GETDS=33,BEGIN=34,END=35,CLEAR=36,XF=37,VP=40,MAT=42,LIGHT=44,LEN=46,CLIPP=48,RS=50,SETTEX=61,TSS=63,PAL=66,CPAL=68,DRAW=70,DRAWI=71,DRAWUP=72,FVF=76,STREAM=83,INDICES=85,TLOCK=16,TUNLOCK=17,TSURF=15,SLOCK=9,SUNLOCK=10 };
#define DLL "d3d8.dll"
#define ENTRY "Direct3DCreate8"
#define SDK 220
#else
enum{ CREATEDEV=16,PRESENT=17,BACKBUF=18,CTEX=23,CVB=26,CIB=27,SETRT=37,GETRT=38,GETDS=40,BEGIN=41,END=42,CLEAR=43,XF=44,VP=47,MAT=49,LIGHT=51,LEN=53,CLIPP=55,RS=57,SETTEX=65,TSS=67,SAMP=69,PAL=71,CPAL=73,DRAW=81,DRAWI=82,DRAWUP=83,FVF=89,STREAM=100,INDICES=104,TLOCK=19,TUNLOCK=20,TSURF=18,SLOCK=13,SUNLOCK=14 };
#define DLL "d3d9.dll"
#define ENTRY "Direct3DCreate9"
#define SDK 32
#endif
#define A WINAPI*
typedef HRESULT(A F1)(Obj); typedef HRESULT(A F2)(Obj,DWORD); typedef HRESULT(A F2p)(Obj,const void*); typedef HRESULT(A F3)(Obj,DWORD,DWORD); typedef HRESULT(A F3p)(Obj,DWORD,const void*);
typedef HRESULT(A F4)(Obj,DWORD,DWORD,DWORD); typedef HRESULT(A F5)(Obj,DWORD,DWORD,DWORD,DWORD);
void*memset(void*d,int v,unsigned n){unsigned char*a=d;while(n--)*a++=(unsigned char)v;return d;}
void*memcpy(void*d,const void*s,unsigned n){unsigned char*a=d;const unsigned char*b=s;while(n--)*a++=*b++;return d;}
void __main(void){}
static Obj dev; static HWND wnd;
static void say(const char*s){DWORD w;int n=0;while(s[n])n++;WriteFile(GetStdHandle(STD_OUTPUT_HANDLE),s,n,&w,0);}
static void die(const char*s){say("FAIL ");say(s);say("\n");ExitProcess(1);}
static DWORD fb(float f){union{float f;DWORD u;}x;x.f=f;return x.u;}
static void rs(DWORD s,DWORD v){((F3)VT(dev)[RS])(dev,s,v);}
static void tss(DWORD i,DWORD s,DWORD v){
#ifndef V8
  static const BYTE m[33]={0,0,0,0,0,0,0,0,0,0,0,0,0,1,2,4,5,6,7,8,9,10,0,0,0,3}; if(s<26&&m[s]){((F4)VT(dev)[SAMP])(dev,i,m[s],v);return;}
#endif
  ((F4)VT(dev)[TSS])(dev,i,s,v);}
static void settex(DWORD i,Obj t){((F3p)VT(dev)[SETTEX])(dev,i,t);}
static void xf(DWORD i,const float*m){((F3p)VT(dev)[XF])(dev,i,m);}
static void fvf(DWORD f){((F2)VT(dev)[FVF])(dev,f);}
static void clear(DWORD fl,DWORD c,float z,DWORD st){((HRESULT(A)(Obj,DWORD,const void*,DWORD,DWORD,float,DWORD))VT(dev)[CLEAR])(dev,0,0,fl,c,z,st);}
static void up(DWORD type,UINT n,const void*v,UINT st){((HRESULT(A)(Obj,DWORD,UINT,const void*,UINT))VT(dev)[DRAWUP])(dev,type,n,v,st);}
static Obj mktex(int w,int h,int lv,DWORD usage,DWORD fmt){Obj t=0;
#ifdef V8
  ((HRESULT(A)(Obj,UINT,UINT,UINT,DWORD,DWORD,DWORD,Obj*))VT(dev)[CTEX])(dev,w,h,lv,usage,fmt,usage?0:1,&t);
#else
  ((HRESULT(A)(Obj,UINT,UINT,UINT,DWORD,DWORD,DWORD,Obj*,void*))VT(dev)[CTEX])(dev,w,h,lv,usage,fmt,usage?0:1,&t,0);
#endif
#ifndef HIDDEN /* 真的顯示卡可能沒有調色盤貼圖：那一格留空 */
  if(!t)die("CreateTexture");
#endif
  return t;}
typedef struct{INT pitch;BYTE*bits;}LR;
static LR tlock(Obj t,UINT l){LR r;((HRESULT(A)(Obj,UINT,LR*,const void*,DWORD))VT(t)[TLOCK])(t,l,&r,0,0);return r;}
static void tunlock(Obj t,UINT l){((F2)VT(t)[TUNLOCK])(t,l);}
static float fsin(float x){float t,r;int k;while(x>3.14159265f)x-=6.2831853f;while(x<-3.14159265f)x+=6.2831853f;t=x;r=x;for(k=1;k<7;k++){r*=-x*x/(float)((2*k)*(2*k+1));t+=r;}return t;}
static float fcos(float x){return fsin(x+1.5707963f);}
static void ident(float*m){int i;for(i=0;i<16;i++)m[i]=(i%5)?0:1;}
static void world(float*m,float a,float x,float y,float z,float s){float b=a*0.63f,ca=fcos(a),sa=fsin(a),cb=fcos(b),sb=fsin(b);ident(m);
  m[0]=ca*s;m[1]=sa*sb*s;m[2]=sa*cb*s;m[5]=cb*s;m[6]=-sb*s;m[8]=-sa*s;m[9]=ca*sb*s;m[10]=ca*cb*s;m[12]=x;m[13]=y;m[14]=z;}
typedef struct{float x,y,z,nx,ny,nz;DWORD c;float u,v;}V; /* 0x152 */
typedef struct{float x,y,z,w;DWORD c;float u,v;}T; /* 0x144 */
#define FV 0x152
#define FT 0x144
static V cube[36];
static void mkcube(void){static const signed char f[6][9]={{-1,1,-1,2,0,0,0,-2,0},{1,1,1,-2,0,0,0,-2,0},{-1,1,1,0,0,-2,0,-2,0},{1,1,-1,0,0,2,0,-2,0},{-1,1,1,2,0,0,0,0,-2},{-1,-1,-1,2,0,0,0,0,2}};
  static const signed char n[6][3]={{0,0,-1},{0,0,1},{-1,0,0},{1,0,0},{0,1,0},{0,-1,0}},q[6][2]={{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};
  static const DWORD t[6]={0xffffffff,0xffffa0a0,0xffa0ffa0,0xffa0a0ff,0xffffffa0,0xffa0ffff};int i,j;
  for(i=0;i<6;i++)for(j=0;j<6;j++){V*p=&cube[i*6+j];int u=q[j][0],v=q[j][1];p->x=(float)(f[i][0]+f[i][3]*u+f[i][6]*v);p->y=(float)(f[i][1]+f[i][4]*u+f[i][7]*v);p->z=(float)(f[i][2]+f[i][5]*u+f[i][8]*v);
    p->nx=n[i][0];p->ny=n[i][1];p->nz=n[i][2];p->c=t[i];p->u=(float)u;p->v=(float)v;}}
static void quad(T*t,float x,float y,float w,float h,float z,DWORD c,float u1,float v1){static const signed char q[6][2]={{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};int i;
  for(i=0;i<6;i++){t[i].x=x+w*q[i][0]-0.5f;t[i].y=y+h*q[i][1]-0.5f;t[i].z=z;t[i].w=1;t[i].c=c;t[i].u=u1*q[i][0];t[i].v=v1*q[i][1];}}
static void rect2(float x,float y,float w,float h,float z,DWORD c,float u1,float v1){T t[6];quad(t,x,y,w,h,z,c,u1,v1);fvf(FT);up(4,2,t,sizeof(T));}
static Obj chk; /* 64x64 棋盤 */
static DWORD ck(int x,int y){if(x<3||y<3||x>60||y>60)return 0xffffd020;if(x-y<3&&y-x<3)return 0xffe02020;return ((x>>3)+(y>>3))&1?0xff0000ff|(DWORD)(40+x*2)<<8:0xfff0f0f0;}
static void base(void){float m[16];int i; /* 每個場景的起始狀態 */
  static const DWORD d[][2]={{7,1},{8,3},{9,2},{14,1},{15,0},{19,5},{20,6},{22,3},{23,4},{24,0},{25,8},{27,0},{28,0},{29,0},{34,0},{35,0},{48,0},{52,0},{53,1},{54,1},{55,1},{56,8},{57,0},{58,~0u},{59,~0u},{137,0},{139,0},{140,0},{141,1},{142,1},{143,0},{145,1},{146,2},{147,0},{148,0},{152,0},{168,15}};
  for(i=0;i<(int)(sizeof(d)/sizeof(d[0]));i++)rs(d[i][0],d[i][1]);
  for(i=0;i<3;i++){settex(i,0);tss(i,1,i?1:4);tss(i,2,2);tss(i,3,i?1:0);tss(i,4,i?1:4);tss(i,5,2);tss(i,6,i?1:0);tss(i,11,i);tss(i,13,1);tss(i,14,1);tss(i,16,1);tss(i,17,1);tss(i,18,0);tss(i,24,0);}
  ident(m);m[14]=5;xf(2,m);for(i=0;i<16;i++)m[i]=0;m[0]=1.8f*H/W;m[5]=1.8f;m[10]=100.0f/99.0f;m[11]=1;m[14]=-100.0f/99.0f;xf(3,m);for(i=0;i<8;i++)((F3)VT(dev)[LEN])(dev,i,0);}
static void docube(float a,float x,float s){float m[16];world(m,a,x,0,0,s);xf(256,m);fvf(FV);up(4,12,cube,sizeof(V));}
static DWORD out[W*H];
static Obj bb(void){Obj s=0;
#ifdef V8
  ((HRESULT(A)(Obj,UINT,UINT,Obj*))VT(dev)[BACKBUF])(dev,0,0,&s);
#else
  ((HRESULT(A)(Obj,UINT,UINT,UINT,Obj*))VT(dev)[BACKBUF])(dev,0,0,0,&s);
#endif
  if(!s)die("GetBackBuffer");return s;}
static int scene;
static void finish(void){LR r;Obj s;int y;char n[12]="s00.raw";HANDLE f;DWORD w;
  ((F1)VT(dev)[END])(dev);s=bb();r.bits=0;((HRESULT(A)(Obj,LR*,const void*,DWORD))VT(s)[SLOCK])(s,&r,0,0x10);if(!r.bits)die("LockRect");
  for(y=0;y<H;y++)memcpy(out+y*W,r.bits+y*r.pitch,W*4);((F1)VT(s)[SUNLOCK])(s);((ULONG(A)(Obj))VT(s)[2])(s);
  n[1]=(char)('0'+scene/10);n[2]=(char)('0'+scene%10);f=CreateFileA(n,GENERIC_WRITE,0,0,CREATE_ALWAYS,0,0);if(f==INVALID_HANDLE_VALUE)die("CreateFile");
  for(y=0;y<H;y+=16)WriteFile(f,out+y*W,W*16*4,&w,0);CloseHandle(f);((HRESULT(A)(Obj,void*,void*,HWND,void*))VT(dev)[PRESENT])(dev,0,0,0,0);say(n);say("\n");scene++;}
static void sc(DWORD c){base();clear(7,c,1.0f,0);((F1)VT(dev)[BEGIN])(dev);}
static void light(int i,int type,DWORD c,float x,float y,float z,float dx,float dy,float dz){float L[26];int k;for(k=0;k<26;k++)L[k]=0;*(DWORD*)L=type;
  for(k=0;k<3;k++)L[1+k]=L[5+k]=((c>>(16-8*k))&255)/255.0f;L[13]=x;L[14]=y;L[15]=z;L[16]=dx;L[17]=dy;L[18]=dz;L[19]=100;L[20]=1;L[21]=1;L[22]=0.05f;L[24]=0.3f;L[25]=0.7f;((F3p)VT(dev)[LIGHT])(dev,i,L);((F3)VT(dev)[LEN])(dev,i,1);}
static void material(float r,float g,float b,float sp,float pw){float M[17];int k;for(k=0;k<17;k++)M[k]=0;M[0]=M[4]=r;M[1]=M[5]=g;M[2]=M[6]=b;M[3]=M[7]=1;M[8]=M[9]=M[10]=sp;M[16]=pw;((F2p)VT(dev)[MAT])(dev,M);}
static Obj vb,ib; static V grid[17*17]; static WORD gi[16*16*6];
static void sphere(void){int i,j;void*p;for(i=0;i<17;i++)for(j=0;j<17;j++){V*v=&grid[i*17+j];float a=i*3.14159265f/16,b=j*6.2831853f/16;v->nx=fsin(a)*fcos(b);v->ny=fcos(a);v->nz=fsin(a)*fsin(b);v->x=v->nx*1.6f;v->y=v->ny*1.6f;v->z=v->nz*1.6f;v->c=0xffffffff;v->u=j/8.0f;v->v=i/16.0f;}
  for(i=0;i<16;i++)for(j=0;j<16;j++){WORD*w=&gi[(i*16+j)*6];int k=i*17+j;w[0]=(WORD)k;w[1]=(WORD)(k+1);w[2]=(WORD)(k+18);w[3]=(WORD)k;w[4]=(WORD)(k+18);w[5]=(WORD)(k+17);}
#ifdef V8
  ((HRESULT(A)(Obj,UINT,DWORD,DWORD,DWORD,Obj*))VT(dev)[CVB])(dev,sizeof(grid)+3*sizeof(V),8,FV,1,&vb);((HRESULT(A)(Obj,UINT,DWORD,DWORD,DWORD,Obj*))VT(dev)[CIB])(dev,sizeof(gi),8,101,1,&ib);
#else
  ((HRESULT(A)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*))VT(dev)[CVB])(dev,sizeof(grid)+3*sizeof(V),8,FV,1,&vb,0);((HRESULT(A)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*))VT(dev)[CIB])(dev,sizeof(gi),8,101,1,&ib,0);
#endif
  if(!vb||!ib)die("CreateVertexBuffer");((HRESULT(A)(Obj,UINT,UINT,void**,DWORD))VT(vb)[11])(vb,0,0,&p,0);memcpy((V*)p+3,grid,sizeof(grid));((F1)VT(vb)[12])(vb);((HRESULT(A)(Obj,UINT,UINT,void**,DWORD))VT(ib)[11])(ib,0,0,&p,0);memcpy(p,gi,sizeof(gi));((F1)VT(ib)[12])(ib);}
static void drawsphere(float a,float x){float m[16];world(m,a,x,0,0.5f,1);xf(256,m);fvf(FV); /* 頂點從緩衝的第 3 點開始，考驗起始頂點 */
#ifdef V8
  ((HRESULT(A)(Obj,UINT,Obj,UINT))VT(dev)[STREAM])(dev,0,vb,sizeof(V));((HRESULT(A)(Obj,Obj,UINT))VT(dev)[INDICES])(dev,ib,3);((HRESULT(A)(Obj,DWORD,UINT,UINT,UINT,UINT))VT(dev)[DRAWI])(dev,4,0,289,0,512);
#else
  ((HRESULT(A)(Obj,UINT,Obj,UINT,UINT))VT(dev)[STREAM])(dev,0,vb,0,sizeof(V));((F2p)VT(dev)[INDICES])(dev,ib);((HRESULT(A)(Obj,DWORD,INT,UINT,UINT,UINT,UINT))VT(dev)[DRAWI])(dev,4,3,0,289,0,512);
#endif
}
static WORD to565(DWORD c){return (WORD)(((c>>19)&31)<<11|((c>>10)&63)<<5|((c>>3)&31));}
void start(void){
  HMODULE d=LoadLibraryA(DLL);DWORD pp[16];Obj d3d;WNDCLASSA wc;RECT r={0,0,W,H};int i,x,y;MSG msg;LR lr;
  if(!d)die(DLL);{Obj(WINAPI*c)(UINT)=(void*)GetProcAddress(d,ENTRY);if(!c)die(ENTRY);d3d=c(SDK);if(!d3d)die("Direct3DCreate");}
  memset(&wc,0,sizeof(wc));wc.lpfnWndProc=DefWindowProcA;wc.hInstance=GetModuleHandleA(0);wc.lpszClassName="scene";RegisterClassA(&wc);AdjustWindowRect(&r,WS_OVERLAPPEDWINDOW,FALSE);
  wnd=CreateWindowExA(0,"scene","D3D scenes",WS_OVERLAPPEDWINDOW,0,0,r.right-r.left,r.bottom-r.top,0,0,wc.hInstance,0);
#ifndef HIDDEN /* 在真的 Windows 上產生標準答案時不顯示視窗 */
  ShowWindow(wnd,SW_SHOW);UpdateWindow(wnd);
#endif
  while(PeekMessageA(&msg,0,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessageA(&msg);}
  memset(pp,0,sizeof(pp));pp[0]=W;pp[1]=H;pp[2]=22;pp[3]=1;
#ifdef V8
  pp[5]=1;pp[6]=(DWORD)wnd;pp[7]=1;pp[8]=1;pp[9]=75;pp[10]=1;
#else
  pp[6]=1;pp[7]=(DWORD)wnd;pp[8]=1;pp[9]=1;pp[10]=75;pp[11]=1;
#endif
  ((HRESULT(A)(Obj,UINT,UINT,HWND,DWORD,void*,Obj*))VT(d3d)[CREATEDEV])(d3d,0,1,wnd,0x40,pp,&dev);if(!dev)die("CreateDevice");
  mkcube();sphere();chk=mktex(64,64,1,0,21);lr=tlock(chk,0);for(y=0;y<64;y++)for(x=0;x<64;x++)((DWORD*)(lr.bits+y*lr.pitch))[x]=ck(x,y);tunlock(chk,0);
  /* 0..3 立方體 */ for(i=0;i<4;i++){sc(0xff101830);settex(0,chk);docube(0.4f+i*0.9f,0,1);finish();}
  /* 4 線性取樣 */ sc(0xff101830);settex(0,chk);tss(0,16,2);tss(0,17,2);docube(2.0f,0,1.3f);finish();
  /* 5 平行光＋環境光＋鏡面 */ sc(0xff000000);rs(137,1);rs(145,0);rs(139,0xff303030);rs(29,1);rs(146,0);material(0.9f,0.5f,0.2f,0.8f,20);light(0,3,0xffffff,0,0,0,0.5f,-0.6f,1);drawsphere(0.3f,0);finish();
  /* 6 點光與聚光 */ sc(0xff000000);rs(137,1);rs(145,0);material(0.8f,0.8f,0.9f,0,0);light(0,1,0xff4020,2.5f,1.5f,-2,0,0,0);light(1,2,0x40ff80,0,0,-4,0,0,1);drawsphere(0.3f,-0.8f);docube(0.9f,1.6f,0.7f);finish();
  /* 7 頂點霧 8 逐點霧（指數） */ for(i=0;i<2;i++){sc(0xff808080);settex(0,chk);rs(28,1);rs(34,0xff808080);rs(i?35:140,i?1:3);rs(36,fb(4));rs(37,fb(6.5f));rs(38,fb(0.2f));docube(0.7f,0,1.2f);finish();}
  /* 9 半透明與相加 */ sc(0xff203040);settex(0,chk);docube(0.5f,0,1);settex(0,0);tss(0,1,2);tss(0,2,0);tss(0,4,2);tss(0,5,0);rs(27,1);rs(7,0);rect2(40,60,120,90,0,0x80ff0000,1,1);rs(20,2);rect2(150,90,130,100,0,0x60ffffff,1,1);finish();
  /* 10 透明度測試、色遮罩 */ sc(0xff204020);settex(0,chk);{Obj t=mktex(16,16,1,0,21);lr=tlock(t,0);for(y=0;y<16;y++)for(x=0;x<16;x++)((DWORD*)(lr.bits+y*lr.pitch))[x]=(DWORD)(x*16)<<24|0xff8000;tunlock(t,0);settex(0,t);rs(15,1);rs(24,0x80);rs(25,7);rs(7,0);rect2(20,20,128,96,0,~0u,1,1);rs(25,2);rect2(160,20,128,96,0,~0u,1,1);rs(15,0);rs(168,2);rect2(20,130,260,80,0,~0u,1,1);settex(0,0);((ULONG(A)(Obj))VT(t)[2])(t);}finish();
  /* 11 樣板：圓形範圍內才畫 */ sc(0xff101010);rs(52,1);rs(57,1);rs(55,3);rs(168,0);rs(14,0);drawsphere(0,0);rs(168,15);rs(14,1);rs(55,1);rs(56,3);rs(7,0);settex(0,chk);rect2(0,0,W,H,0,~0u,5,4);finish();
  /* 12 16 位元貼圖、亮度、調色盤 */ sc(0xff000000);rs(7,0);{static const DWORD f[6]={23,25,26,50,51,41};static DWORD pal[256];for(i=0;i<256;i++)pal[i]=(DWORD)i|(DWORD)(255-i)<<8|0x400000|0xff000000;((F3p)VT(dev)[PAL])(dev,0,pal);((F2)VT(dev)[CPAL])(dev,0);
    for(i=0;i<6;i++){Obj t=mktex(32,32,1,0,f[i]);if(!t)continue;lr=tlock(t,0);for(y=0;y<32;y++)for(x=0;x<32;x++){DWORD c=0xff000000|(DWORD)(x*8)<<16|(DWORD)(y*8)<<8|(DWORD)((x^y)&8)*16;BYTE*p=lr.bits+y*lr.pitch;
        if(i==0)((WORD*)p)[x]=to565(c);else if(i==1)((WORD*)p)[x]=(WORD)(0x8000|((c>>19)&31)<<10|((c>>11)&31)<<5|((c>>3)&31));else if(i==2)((WORD*)p)[x]=(WORD)(0xf000|((c>>20)&15)<<8|((c>>12)&15)<<4|((c>>4)&15));else if(i==3)p[x]=(BYTE)(x*8);else if(i==4)((WORD*)p)[x]=(WORD)(0xff00|(y*8));else p[x]=(BYTE)(x*4+y*4);}
      tunlock(t,0);settex(0,t);rect2((float)(10+(i%3)*104),(float)(10+i/3*112),96,96,0,~0u,1,1);settex(0,0);((ULONG(A)(Obj))VT(t)[2])(t);}}finish();
  /* 13 DXT1、DXT3、DXT5 */ sc(0xff404040);rs(7,0);{static const DWORD f[3]={0x31545844,0x33545844,0x35545844};for(i=0;i<3;i++){Obj t=mktex(16,16,1,0,f[i]);lr=tlock(t,0);for(y=0;y<4;y++)for(x=0;x<4;x++){BYTE*p=lr.bits+y*lr.pitch+x*(i?16:8);int k;if(i==1)for(k=0;k<8;k++)p[k]=(BYTE)(k*0x21+x*16);if(i==2){p[0]=250;p[1]=(BYTE)(x*30);for(k=2;k<8;k++)p[k]=(BYTE)(0x53*k+y);}if(i)p+=8;
        *(WORD*)p=(WORD)(0xf800-y*0x1000);*(WORD*)(p+2)=(WORD)(0x001f+x*0x100);*(DWORD*)(p+4)=0xe4e4e4e4u^(DWORD)(x*0x1111);}tunlock(t,0);settex(0,t);rs(27,1);rect2((float)(10+i*104),60,96,96,0,~0u,1,1);settex(0,0);((ULONG(A)(Obj))VT(t)[2])(t);}}finish();
  /* 14 定址方式 */ sc(0xff000000);rs(7,0);settex(0,chk);for(i=0;i<3;i++){tss(0,13,i+1);tss(0,14,i+1);rect2((float)(10+i*104),60,96,96,0,~0u,2.5f,2.5f);}finish();
  /* 15 帶狀、扇形、線、點 */ sc(0xff000000);rs(22,1);tss(0,1,2);tss(0,2,0);tss(0,4,2);tss(0,5,0);fvf(FT);{T t[10];for(i=0;i<10;i++){t[i].x=20.0f+i*18;t[i].y=(i&1)?90.0f:30.0f;t[i].z=0.5f;t[i].w=1;t[i].c=0xff000000|(DWORD)(i*36)<<16|(DWORD)(255-i*36);t[i].u=t[i].v=0;}up(5,6,t,sizeof(T));
    for(i=0;i<10;i++){float a=i*0.6981317f;t[i].x=i?230+50*fcos(a):230;t[i].y=i?70+50*fsin(a):70;t[i].c=i?0xff00ff00|(DWORD)(i*25)<<16:~0u;}up(6,8,t,sizeof(T));for(i=0;i<10;i++){t[i].x=20.0f+i*30;t[i].y=(i&1)?140.0f:180.0f;t[i].c=0xffffff00;}up(2,5,t,sizeof(T));for(i=0;i<10;i++)t[i].y+=50;up(3,9,t,sizeof(T));for(i=0;i<10;i++){t[i].y=135;}up(1,10,t,sizeof(T));}finish();
  /* 16 裁切面 */ sc(0xff101830);settex(0,chk);{float p[4]={0.7f,0.7f,0,0.2f};((F3p)VT(dev)[CLIPP])(dev,0,p);rs(152,1);docube(0.6f,0,1.2f);}finish();
  /* 17 畫到貼圖再貼到立方體 */ base();{Obj t=mktex(128,128,1,1,22),s=0,o=0,z=0;((HRESULT(A)(Obj,UINT,Obj*))VT(t)[TSURF])(t,0,&s);if(!s)die("GetSurfaceLevel");
#ifdef V8
    ((HRESULT(A)(Obj,Obj*))VT(dev)[GETRT])(dev,&o);((HRESULT(A)(Obj,Obj*))VT(dev)[GETDS])(dev,&z);((HRESULT(A)(Obj,Obj,Obj))VT(dev)[SETRT])(dev,s,z);
#else
    ((HRESULT(A)(Obj,UINT,Obj*))VT(dev)[GETRT])(dev,0,&o);((HRESULT(A)(Obj,Obj*))VT(dev)[GETDS])(dev,&z);((HRESULT(A)(Obj,UINT,Obj))VT(dev)[SETRT])(dev,0,s);
#endif
    clear(3,0xff602080,1,0);((F1)VT(dev)[BEGIN])(dev);settex(0,chk);docube(1.1f,0,1.4f);((F1)VT(dev)[END])(dev);
#ifdef V8
    ((HRESULT(A)(Obj,Obj,Obj))VT(dev)[SETRT])(dev,o,z);
#else
    ((HRESULT(A)(Obj,UINT,Obj))VT(dev)[SETRT])(dev,0,o);
#endif
    sc(0xff101830);settex(0,t);docube(0.5f,0,1.1f);finish();settex(0,0);}
  /* 18 鎖住背景緩衝直接寫像素，再疊畫 */ sc(0xff101830);settex(0,chk);docube(0.5f,0,1);((F1)VT(dev)[END])(dev);{Obj s=bb();((HRESULT(A)(Obj,LR*,const void*,DWORD))VT(s)[SLOCK])(s,&lr,0,0);for(y=40;y<200;y++)for(x=60;x<120;x++)((DWORD*)(lr.bits+y*lr.pitch))[x]=0xff00c0ff;((F1)VT(s)[SUNLOCK])(s);((ULONG(A)(Obj))VT(s)[2])(s);}((F1)VT(dev)[BEGIN])(dev);rs(7,0);rect2(90,90,60,60,0,~0u,1,1);finish();
  /* 19 視埠 */ sc(0xff101830);settex(0,chk);{DWORD v[6]={40,30,160,120,0,0};v[5]=fb(1);((F2p)VT(dev)[VP])(dev,v);clear(3,0xff303000,1,0);docube(0.8f,0,1.2f);v[0]=v[1]=0;v[2]=W;v[3]=H;((F2p)VT(dev)[VP])(dev,v);}finish();
  /* 20 多層貼圖（軟體畫法沒有） */ sc(0xff101830);{Obj t=mktex(64,64,0,0,21);int l;for(l=0;l<7;l++){lr=tlock(t,l);for(y=0;y<64>>l;y++)for(x=0;x<64>>l;x++)((DWORD*)(lr.bits+y*lr.pitch))[x]=l==0?ck(x,y):l==1?0xffff0000:l==2?0xff00ff00:0xff0000ff;tunlock(t,l);}settex(0,t);tss(0,18,1);rs(7,0);rect2(10,10,64,64,0,~0u,1,1);rect2(90,10,32,32,0,~0u,1,1);rect2(140,10,16,16,0,~0u,1,1);rect2(170,10,8,8,0,~0u,1,1);settex(0,0);}finish();
  /* 21 兩層貼圖相乘 22 相加、單一係數（軟體畫法沒有） */ for(i=0;i<2;i++){sc(0xff000000);settex(0,chk);settex(1,chk);tss(1,1,i?7:4);tss(1,2,2);tss(1,3,1);tss(1,11,0);tss(1,4,1);if(i){rs(60,0xff804020);tss(0,1,4);tss(0,3,3);}docube(0.5f,0,1);finish();}
  /* 23 跨過近平面 */ sc(0xff101830);settex(0,chk);rs(22,1);{float m[16];world(m,0,0,-0.2f,-4.6f,1);m[0]=3;m[10]=3;xf(256,m);fvf(FV);up(4,12,cube,sizeof(V));}finish();
  /* 24 同一頂點緩衝畫多次（留在顯示卡） */ sc(0xff101830);settex(0,chk);for(i=0;i<4;i++)drawsphere(i*0.5f,-2.4f+i*1.6f);finish();
  say("DONE\n");ExitProcess(0);}
