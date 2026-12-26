/* Glide 3 端到端驗收：開窗、畫幾何與貼圖（調色盤、565、色鍵、混合、LFB），
 * 用 grLfbReadRegion 讀回比對像素，逐項印 PASS／FAIL；之後播一段動畫供錄影。
 * 建置：python build_glide_test.py。不需 C 執行期。 */
typedef unsigned long DWORD; typedef unsigned char BYTE; typedef unsigned short WORD; typedef void* HANDLE; typedef void* HWND; typedef int BOOL;
#define WINAPI __stdcall
__declspec(dllimport) HANDLE WINAPI GetStdHandle(DWORD);
__declspec(dllimport) BOOL WINAPI WriteFile(HANDLE,const void*,DWORD,DWORD*,void*);
__declspec(dllimport) void WINAPI ExitProcess(DWORD);
__declspec(dllimport) HANDLE WINAPI LoadLibraryA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) void WINAPI Sleep(DWORD);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
__declspec(dllimport) HWND WINAPI CreateWindowExA(DWORD,const char*,const char*,DWORD,int,int,int,int,HWND,void*,void*,void*);
__declspec(dllimport) BOOL WINAPI PeekMessageA(void*,HWND,unsigned,unsigned,unsigned);
__declspec(dllimport) long WINAPI DispatchMessageA(const void*);

static HANDLE out;
static void puts_(const char*s){ DWORD n=0,w; while(s[n])n++; WriteFile(out,s,n,&w,0); }
static void putn(long v){ char b[16]; int i=15,neg=v<0; b[i]=0; if(neg)v=-v; do{ b[--i]='0'+v%10; v/=10; }while(v); if(neg)b[--i]='-'; puts_(b+i); }
static int fails, passes;
static void* mz(void*p,int n){ BYTE*b=p; while(n--)*b++=0; return p; }

#define FNS(X) \
 X(void,grGlideInit,(void)) X(void,grGlideShutdown,(void)) X(void,grSstSelect,(int)) \
 X(void,guGammaCorrectionRGB,(float,float,float)) X(DWORD,grSstWinOpen,(HWND,int,int,int,int,int,int)) X(BOOL,grSstWinClose,(DWORD)) \
 X(DWORD,grGet,(DWORD,DWORD,long*)) X(const char*,grGetString,(DWORD)) X(void*,grGetProcAddress,(const char*)) \
 X(void,grVertexLayout,(DWORD,long,DWORD)) X(void,grBufferClear,(DWORD,DWORD,DWORD)) X(void,grBufferSwap,(DWORD)) \
 X(void,grDrawTriangle,(const void*,const void*,const void*)) X(void,grDrawVertexArray,(DWORD,DWORD,void*)) \
 X(void,grDrawVertexArrayContiguous,(DWORD,DWORD,void*,DWORD)) X(void,grDrawLine,(const void*,const void*)) X(void,grDrawPoint,(const void*)) \
 X(void,grColorCombine,(DWORD,DWORD,DWORD,DWORD,BOOL)) X(void,grAlphaCombine,(DWORD,DWORD,DWORD,DWORD,BOOL)) \
 X(void,grTexCombine,(DWORD,DWORD,DWORD,DWORD,DWORD,BOOL,BOOL)) X(void,grConstantColorValue,(DWORD)) \
 X(void,grAlphaBlendFunction,(DWORD,DWORD,DWORD,DWORD)) X(void,grChromakeyMode,(DWORD)) X(void,grChromakeyValue,(DWORD)) \
 X(void,grTexDownloadMipMap,(DWORD,DWORD,DWORD,const void*)) X(void,grTexSource,(DWORD,DWORD,DWORD,const void*)) \
 X(void,grTexDownloadTable,(DWORD,const void*)) X(void,grTexFilterMode,(DWORD,DWORD,DWORD)) X(void,grTexClampMode,(DWORD,DWORD,DWORD)) \
 X(DWORD,grTexTextureMemRequired,(DWORD,const void*)) X(DWORD,grTexMinAddress,(DWORD)) X(DWORD,grTexMaxAddress,(DWORD)) \
 X(BOOL,grLfbLock,(DWORD,DWORD,DWORD,DWORD,BOOL,void*)) X(BOOL,grLfbUnlock,(DWORD,DWORD)) \
 X(BOOL,grLfbReadRegion,(DWORD,DWORD,DWORD,DWORD,DWORD,DWORD,void*)) \
 X(BOOL,grLfbWriteRegion,(DWORD,DWORD,DWORD,DWORD,DWORD,DWORD,BOOL,long,void*)) \
 X(void,grDepthBufferMode,(DWORD)) X(void,grDepthBufferFunction,(DWORD)) X(void,grDepthMask,(BOOL)) \
 X(void,grAlphaTestFunction,(DWORD)) X(void,grAlphaTestReferenceValue,(DWORD)) X(void,grClipWindow,(DWORD,DWORD,DWORD,DWORD)) \
 X(void,grGlideGetState,(void*)) X(void,grGlideSetState,(const void*)) \
 X(void,grFogMode,(DWORD)) X(void,grFogColorValue,(DWORD)) X(void,grFogTable,(const BYTE*)) X(void,guFogGenerateLinear,(BYTE*,float,float))

#define DECL(r,n,a) typedef r (WINAPI *T_##n) a; static T_##n n;
FNS(DECL)

/* 頂點：x y oow argb s t */
typedef struct { float x,y,oow; DWORD argb; float s,t; } V;
typedef struct { int smallLod,largeLod,aspect; DWORD format; void*data; } TexInfo;
typedef struct { DWORD size; void*ptr; DWORD stride; DWORD writeMode; DWORD origin; } LfbInfo;

static void pump(void){ DWORD msg[8]; while(PeekMessageA(msg,0,0,0,1)) DispatchMessageA(msg); }
static V mkv(float x,float y,DWORD c,float s,float t){ V v={x,y,1.0f,c,s,t}; return v; }
static void quad(float x,float y,float w,float h,DWORD c,float s0,float t0,float s1,float t1){
  V q[4]; q[0]=mkv(x,y,c,s0,t0); q[1]=mkv(x+w,y,c,s1,t0); q[2]=mkv(x+w,y+h,c,s1,t1); q[3]=mkv(x,y+h,c,s0,t1);
  grDrawVertexArrayContiguous(5,4,q,sizeof(V));
}
static WORD px1[4];
static void check(const char*name,int x,int y,int er,int eg,int eb){
  int r,g,b,dr,dg,db;
  grLfbReadRegion(1,x,y,1,1,4,px1);
  r=(px1[0]>>11)*255/31; g=((px1[0]>>5)&63)*255/63; b=(px1[0]&31)*255/31;
  dr=r-er; dg=g-eg; db=b-eb; if(dr<0)dr=-dr; if(dg<0)dg=-dg; if(db<0)db=-db;
  if(dr<=12&&dg<=12&&db<=12){ passes++; puts_("PASS "); puts_(name); puts_("\n"); }
  else { fails++; puts_("FAIL "); puts_(name); puts_(" got "); putn(r); puts_(","); putn(g); puts_(","); putn(b);
         puts_(" want "); putn(er); puts_(","); putn(eg); puts_(","); putn(eb); puts_("\n"); }
}
/* 畫面上實際顯示的顏色（伽瑪在顯示時才套，LFB 讀不到）：從視窗讀像素 */
typedef HANDLE (__stdcall*FGetDC)(HWND); typedef int (__stdcall*FRelDC)(HWND,HANDLE); typedef DWORD (__stdcall*FGetPixel)(HANDLE,int,int);
static void shown(const char*name,HWND w,int want){
  FGetDC gdc=(FGetDC)GetProcAddress(LoadLibraryA("user32.dll"),"GetDC"); FRelDC rdc=(FRelDC)GetProcAddress(LoadLibraryA("user32.dll"),"ReleaseDC");
  FGetPixel gp=(FGetPixel)GetProcAddress(LoadLibraryA("gdi32.dll"),"GetPixel"); HANDLE dc=gdc(w); DWORD c=gp(dc,300,200); int i,ok=1; rdc(w,dc);
  for(i=0;i<3;i++){ int d=(int)((c>>(i*8))&255)-want; if(d<-2||d>2)ok=0; }
  if(ok){ passes++; puts_("PASS "); } else { fails++; puts_("FAIL "); }
  puts_(name); if(!ok){ puts_(" got "); putn((long)(c&255)); puts_(","); putn((long)((c>>8)&255)); puts_(","); putn((long)((c>>16)&255)); puts_(" want "); putn(want); } puts_("\n");
}
static BYTE tex8[64*64]; static WORD tex16[64*64]; static DWORD pal[256];

static void textured(void){
  grColorCombine(3,8,0,1,0);          /* 輸出＝貼圖 */
  grAlphaCombine(3,8,0,1,0);
  grTexCombine(0,1,0,1,0,0,0);
}
static void flat(void){ grColorCombine(1,0,0,0,0); grAlphaCombine(1,0,0,0,0); }  /* 頂點色 */

void start(void){
  HANDLE dll; HWND hwnd; long v[4]; DWORD ctx; int i,x,y; TexInfo ti8, ti16; V a,b,c;
  out=GetStdHandle((DWORD)-11);
  dll=LoadLibraryA("glide3x.dll");
  if(!dll){ puts_("FAIL LoadLibrary\n"); ExitProcess(1); }
#define LOAD(r,n,a) n=(T_##n)GetProcAddress(dll,#n); if(!n){ puts_("FAIL missing " #n "\n"); ExitProcess(1); }
  FNS(LOAD)
  hwnd=CreateWindowExA(0,"STATIC","GLIDE TEST",0x90000000,0,0,640,480,0,0,0,0);
  grGlideInit(); grSstSelect(0);
  /* 0 顏色格式 RGBA（Diablo II 這樣開）：常數色與清除色照這個格式；頂點的 PARGB 固定是 ARGB */
  ctx=grSstWinOpen(hwnd,7,0,2,0,2,1);
  if(ctx){
    grVertexLayout(0x01,0,1); grVertexLayout(0x03,8,1); grVertexLayout(0x30,12,1); grVertexLayout(0x40,16,1);
    grBufferClear(0x203040ff,0,0xffff); check("rgba clear",5,5,0x20,0x30,0x40);
    flat(); quad(20,20,40,40,0xffff4c4c,0,0,0,0); check("rgba vertex is argb",40,40,255,0x4c,0x4c);
    grConstantColorValue(0x123456ff); grColorCombine(1,0,1,0,0); quad(80,20,40,40,0xffffffff,0,0,0,0); check("rgba constant",100,40,0x12,0x34,0x56);
    /* 開窗後不設伽瑪：驅動預設 1.3，64 顯示成 88；程式設定時整張取代，不疊加 */
    grBufferClear(0x404040ff,0,0xffff); grBufferSwap(1); pump(); /* 視窗第一次重畫底色會蓋掉，再換一頁 */ grBufferClear(0x404040ff,0,0xffff); grBufferSwap(1); shown("default gamma 1.3",hwnd,88);
    guGammaCorrectionRGB(1.0f,1.0f,1.0f); grBufferClear(0x404040ff,0,0xffff); grBufferSwap(1); pump(); shown("gamma 1.0 replaces",hwnd,64);
    grSstWinClose(ctx);
  }
  ctx=grSstWinOpen(hwnd,7,0,0,0,2,1);
  if(!ctx){ puts_("FAIL grSstWinOpen (no host)\n"); ExitProcess(2); }
  puts_("renderer "); puts_(grGetString(0xa2)); puts_(" "); puts_(grGetString(0xa4)); puts_("\n");
  grGet(0x13,4,v); puts_("tmu "); putn(v[0]); puts_("\n");
  grGet(0x0d,4,v); puts_("tmu memory "); putn(v[0]); puts_("\n");
  if(grGetProcAddress("grDrawTriangle")) { passes++; puts_("PASS grGetProcAddress\n"); } else { fails++; puts_("FAIL grGetProcAddress\n"); }
  grVertexLayout(0x01,0,1); grVertexLayout(0x03,8,1); grVertexLayout(0x30,12,1); grVertexLayout(0x40,16,1);

  for(i=0;i<256;i++) pal[i]=(DWORD)((i*7)&255)<<16 | (DWORD)i<<8 | 40;
  pal[1]=0xff0000; pal[2]=0x00ff00; pal[3]=0x0000ff; pal[4]=0xff00ff; pal[5]=0xffffff;
  for(y=0;y<64;y++)for(x=0;x<64;x++){ tex8[y*64+x]=(BYTE)(x<32?(y<32?1:2):(y<32?3:4)); tex16[y*64+x]=(WORD)(((x>>1)<<11)|((y)<<5)|16); }
  ti8.smallLod=ti8.largeLod=6; ti8.aspect=0; ti8.format=5; ti8.data=tex8;
  ti16.smallLod=ti16.largeLod=6; ti16.aspect=0; ti16.format=0xa; ti16.data=tex16;
  grTexDownloadTable(2,pal);
  grTexDownloadMipMap(0,0,3,&ti8);
  grTexDownloadMipMap(0,grTexTextureMemRequired(3,&ti8),3,&ti16);
  grTexFilterMode(0,0,0); grTexClampMode(0,1,1);

  /* 1 清除與讀回 */
  grBufferClear(0xff203040,0,0xffff);
  check("clear",5,5,0x20,0x30,0x40);
  /* 2 頂點色三角形 */
  flat();
  a=mkv(10,10,0xffff0000,0,0); b=mkv(110,10,0xffff0000,0,0); c=mkv(10,110,0xffff0000,0,0);
  grDrawTriangle(&a,&b,&c);
  check("triangle inside",30,30,255,0,0);
  check("triangle outside",100,100,0x20,0x30,0x40);
  /* 3 調色盤貼圖四象限 */
  textured(); grTexSource(0,0,3,&ti8);
  quad(200,10,128,128,0xffffffff,0,0,256,256);
  check("p8 top-left",232,42,255,0,0);
  check("p8 bottom-left",232,106,0,255,0);
  check("p8 top-right",296,42,0,0,255);
  check("p8 bottom-right",296,106,255,0,255);
  /* 4 換色盤不重傳貼圖 */
  pal[1]=0x00ffff; grTexDownloadTable(2,pal);
  quad(340,10,128,128,0xffffffff,0,0,256,256);
  check("p8 palette swap",372,42,0,255,255);
  check("p8 old draw kept",232,42,255,0,0);
  /* 5 色鍵：挖掉藍色象限 */
  grChromakeyValue(0xff0000ff); grChromakeyMode(1);
  quad(480,10,128,128,0xffffffff,0,0,256,256);
  grChromakeyMode(0);
  check("chromakey hole",576,42,0x20,0x30,0x40);
  check("chromakey rest",512,106,0,255,0);
  /* 6 565 貼圖 */
  grTexSource(0,grTexTextureMemRequired(3,&ti8),3,&ti16);
  quad(10,150,128,128,0xffffffff,0,0,256,256);
  check("rgb565 mid",74,214,((16*255)/31),((32*255)/63),((16*255)/31));
  /* 7 貼圖乘常數色 */
  grConstantColorValue(0xff808080); grColorCombine(3,1,1,1,0); grTexSource(0,0,3,&ti8);
  quad(150,150,128,128,0xffffffff,0,0,256,256);
  check("modulate constant",182,246,0,128,0);
  /* 8 透明混合 */
  flat(); quad(10,300,100,100,0xff0000ff,0,0,0,0);
  grAlphaBlendFunction(1,5,4,0); quad(10,300,100,100,0x80ff0000,0,0,0,0); grAlphaBlendFunction(4,0,4,0);
  check("alpha blend",50,350,128,0,127);
  /* 9 透明度測試 */
  grAlphaTestReferenceValue(200); grAlphaTestFunction(4); quad(130,300,100,100,0x40ffffff,0,0,0,0); grAlphaTestFunction(7);
  check("alpha test rejects",180,350,0x20,0x30,0x40);
  /* 10 深度緩衝 */
  grDepthBufferMode(2); grDepthBufferFunction(1); grDepthMask(1);
  { V q[4]={{250,300,1.0f,0xff00ff00,0,0},{350,300,1.0f,0xff00ff00,0,0},{350,400,1.0f,0xff00ff00,0,0},{250,400,1.0f,0xff00ff00,0,0}};
    grDrawVertexArrayContiguous(5,4,q,sizeof(V));
    for(i=0;i<4;i++){ q[i].oow=0.01f; q[i].argb=0xffff0000; }
    grDrawVertexArrayContiguous(5,4,q,sizeof(V)); }
  grDepthBufferMode(0);
  check("w buffer keeps near",300,350,0,255,0);
  /* 11 剪裁窗 */
  grClipWindow(370,300,420,400); quad(370,300,100,100,0xffffff00,0,0,0,0); grClipWindow(0,0,640,480);
  check("clip inside",395,350,255,255,0);
  check("clip outside",445,350,0x20,0x30,0x40);
  /* 12 線性畫面緩衝寫入與讀取 */
  { LfbInfo info; mz(&info,sizeof info); info.size=sizeof info;
    if(grLfbLock(1,1,0,0,0,&info)){
      for(y=420;y<460;y++){ WORD*row=(WORD*)((BYTE*)info.ptr+y*info.stride); for(x=10;x<110;x++) row[x]=0xffe0; }
      grLfbUnlock(1,1);
    }
    check("lfb write",50,440,255,255,0);
    check("lfb write keeps others",50,30,255,0,0);
    if(grLfbLock(0,1,0,0,0,&info)){
      WORD p=((WORD*)((BYTE*)info.ptr+440*info.stride))[50];
      grLfbUnlock(0,1);
      if(p==0xffe0){ passes++; puts_("PASS lfb read\n"); } else { fails++; puts_("FAIL lfb read\n"); }
    }
    for(i=0;i<64*64;i++) tex16[i]=0x07ff;
    grLfbWriteRegion(1,130,420,0,40,40,0,128,tex16);
    check("lfb write region",150,440,0,255,255);
  }
  /* 13 狀態存取 */
  { static BYTE st[2048]; grGet(0x06,4,v);
    if(v[0]<=(long)sizeof st){ grConstantColorValue(0xff123456); grGlideGetState(st); grConstantColorValue(0xff000000); grGlideSetState(st);
      grColorCombine(1,0,1,0,0); quad(200,420,40,40,0xffffffff,0,0,0,0); check("get/set state",220,440,0x12,0x34,0x56); flat(); } }
  grBufferSwap(1); pump();
  puts_("RESULT pass "); putn(passes); puts_(" fail "); putn(fails); puts_("\n");

  /* 動畫：旋轉貼圖方塊與彩色扇形，每幀換色盤 */
  { static const float SN[16]={0,.3827f,.7071f,.9239f,1,.9239f,.7071f,.3827f,0,-.3827f,-.7071f,-.9239f,-1,-.9239f,-.7071f,-.3827f};
    DWORD t0=GetTickCount(); int f;
    for(f=0;f<600 && GetTickCount()-t0<20000;f++){
      float cs=SN[(f+4)&15], sn=SN[f&15]; V q[4]; int k;
      grBufferClear(0xff101828,0,0xffff);
      textured(); grTexSource(0,0,3,&ti8);
      pal[1]=(DWORD)((f*4)&255)<<16|0x2040; grTexDownloadTable(2,pal);
      for(k=0;k<4;k++){
        float ox=(k==1||k==2)?150:-150, oy=k>=2?150:-150;
        q[k]=mkv(320+ox*cs-oy*sn, 240+ox*sn+oy*cs, 0xffffffff, (k==1||k==2)?256:0, k>=2?256:0);
      }
      grDrawVertexArrayContiguous(5,4,q,sizeof(V));
      flat(); grAlphaBlendFunction(1,4,4,0);
      { V fan[10]; fan[0]=mkv(90+f%460,400,0x80ffffff,0,0);
        for(k=1;k<10;k++) fan[k]=mkv(90+f%460+70*SN[((k-1)*2+4)&15], 400+70*SN[((k-1)*2)&15], 0x80000000|(0x203040u*k), 0,0);
        grDrawVertexArrayContiguous(5,10,fan,sizeof(V)); }
      grAlphaBlendFunction(4,0,4,0);
      grBufferSwap(1); pump(); Sleep(10);
    }
    puts_("frames "); putn(f); puts_(" ms "); putn((long)(GetTickCount()-t0)); puts_("\n");
  }
  grSstWinClose(ctx); grGlideShutdown();
  ExitProcess(fails?1:0);
}
