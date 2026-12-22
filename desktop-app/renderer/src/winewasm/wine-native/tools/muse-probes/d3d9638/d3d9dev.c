/* d3d9 step-2 acceptance: IDirect3DDevice9 vt119 (d3d9.h indices),
 * desc9 order, sampler-state split + TSS mirror, shader/decl/state-
 * block/query objects, StretchRect/ColorFill/UpdateSurface/
 * GetRenderTargetData/offscreen surface, RT/DS split, stream
 * offset/freq, ProcessVertices new signature, DrawPrimitive.
 * Navy bg + green triangle = pass; red bg = some check failed. */
#include <windows.h>
static int g_fail;
typedef void*Obj;
static void**vt(Obj o){return *(void***)o;}
static void chk(int ok){ if(!ok)g_fail++; }
void __main(void){}
void *memcpy(void*d,const void*s,unsigned n){unsigned char*a=d;const unsigned char*b=s;while(n--)*a++=*b++;return d;}
void *memset(void*d,int v,unsigned n){unsigned char*a=d;while(n--)*a++=(unsigned char)v;return d;}
int main(void);
void _start(void){ExitProcess((UINT)main());}
typedef LONG(WINAPI*F0)(Obj);
typedef LONG(WINAPI*F1)(Obj,DWORD);
typedef LONG(WINAPI*F1p)(Obj,void*);
typedef LONG(WINAPI*F2)(Obj,DWORD,DWORD);
typedef LONG(WINAPI*F2p)(Obj,DWORD,void*);
typedef LONG(WINAPI*F3)(Obj,DWORD,DWORD,DWORD);
typedef LONG(WINAPI*F3p)(Obj,DWORD,DWORD,void*);
static DWORD surf_px(Obj s,int x,int y){
  struct{int pitch;DWORD*bits;}lr; lr.pitch=0;lr.bits=0;
  if(((LONG(WINAPI*)(Obj,void*,const void*,DWORD))vt(s)[9])(s,&lr,0,0)!=0||!lr.bits)return 0xdead;
  DWORD v=lr.bits[y*(lr.pitch/4)+x];
  ((F0)vt(s)[10])(s); return v; }
int main(void){
  WNDCLASSA wc; int i; char*p=(char*)&wc;
  for(i=0;i<(int)sizeof(wc);i++)p[i]=0;
  wc.lpfnWndProc=DefWindowProcA; wc.hInstance=GetModuleHandleA(0);
  wc.lpszClassName="wine-example"; wc.hbrBackground=(HBRUSH)(COLOR_WINDOW+1);
  RegisterClassA(&wc);
  HWND hwnd=CreateWindowExA(0,"wine-example","d3d9dev",WS_OVERLAPPEDWINDOW|WS_VISIBLE,40,40,660,520,0,0,wc.hInstance,0);
  chk(hwnd!=0);
  HMODULE dll=LoadLibraryA("d3d9.dll"); chk(dll!=0);
  typedef Obj(WINAPI*Create9)(UINT);
  Create9 create9=dll?(Create9)GetProcAddress(dll,"Direct3DCreate9"):0;
  chk(create9!=0);
  Obj d3d=create9?create9(32):0; chk(d3d!=0);
  if(!d3d)return 1;
  DWORD pp[14]; for(i=0;i<14;i++)pp[i]=0;
  pp[0]=640; pp[1]=480; pp[2]=22; pp[3]=1; pp[6]=1;
  pp[7]=(DWORD)hwnd; pp[8]=1; pp[13]=0x80000000;
  Obj dev=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,HWND,DWORD,DWORD*,Obj*))vt(d3d)[16])
      (d3d,0,1,hwnd,0x40,pp,&dev)==0&&dev!=0);
  if(!dev)return 2;
  chk(((F0)vt(dev)[5])(dev)==0);                       /* EvictManagedResources */
  chk(((UINT(WINAPI*)(Obj))vt(dev)[15])(dev)==1);      /* GetNumberOfSwapChains */
  Obj swap=0;
  chk(((F2p)vt(dev)[14])(dev,0,&swap)==0&&swap!=0);    /* GetSwapChain */
  if(swap){ DWORD sp[14]; for(i=0;i<14;i++)sp[i]=0xdead;
    chk(((F1p)vt(swap)[9])(swap,sp)==0&&sp[0]==640&&sp[1]==480); /* GetPresentParameters */
    DWORD dm[4]={0,0,0,0};
    chk(((F1p)vt(swap)[7])(swap,dm)==0&&dm[0]==640&&dm[1]==480); /* GetDisplayMode */
    DWORD rs[2]={9,9};
    chk(((F1p)vt(swap)[6])(swap,rs)==0&&rs[0]==0); }   /* GetRasterStatus */
  chk(((F2p)vt(dev)[14])(dev,1,&swap)!=0);             /* swap 1 invalid */
  DWORD dm[4]={0,0,0,0};
  chk(((LONG(WINAPI*)(Obj,UINT,DWORD*))vt(dev)[8])(dev,0,dm)==0&&dm[0]==640);
  DWORD rst[2]={9,9};
  chk(((LONG(WINAPI*)(Obj,UINT,DWORD*))vt(dev)[19])(dev,0,rst)==0&&rst[0]==0);
  chk(((F1)vt(dev)[20])(dev,1)==0);                    /* SetDialogBoxMode */
  static WORD ramp[3][256],ramp2[3][256];
  for(i=0;i<256;i++){ramp[0][i]=(WORD)(i<<8);ramp[1][i]=(WORD)(255-i);ramp[2][i]=(WORD)i;}
  chk(((LONG(WINAPI*)(Obj,UINT,DWORD,void*))vt(dev)[21])(dev,0,0,ramp)==0);
  chk(((LONG(WINAPI*)(Obj,UINT,void*))vt(dev)[22])(dev,0,ramp2)==0&&
      ramp2[0][200]==(200<<8)&&ramp2[1][7]==248);
  for(i=0;i<256;i++){ramp[0][i]=(WORD)(i<<8);ramp[1][i]=(WORD)(i<<8);ramp[2][i]=(WORD)(i<<8);}
  ((LONG(WINAPI*)(Obj,UINT,DWORD,void*))vt(dev)[21])(dev,0,0,ramp); /* identity back */
  /* offscreen + ColorFill + desc9 */
  Obj off=0,off2=0,big=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,DWORD,DWORD,Obj*,void*))vt(dev)[36])
      (dev,64,64,22,0,&off,0)==0&&off!=0);             /* CreateOffscreenPlainSurface */
  DWORD desc[8]; for(i=0;i<8;i++)desc[i]=0xdead;
  chk(((F1p)vt(off)[8])(off,desc)==0&&desc[0]==22&&desc[6]==64&&desc[7]==64);
  LONG rect[4]={8,8,40,40};
  chk(((LONG(WINAPI*)(Obj,Obj,const LONG*,DWORD))vt(dev)[35])(dev,off,rect,0xFFFF0000)==0);
  chk(surf_px(off,20,20)==0xFFFF0000&&surf_px(off,4,4)==0);
  LONG badrect[4]={0,0,999,10};
  chk(((LONG(WINAPI*)(Obj,Obj,const LONG*,DWORD))vt(dev)[35])(dev,off,badrect,0)!=0);
  /* StretchRect 64->128 */
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,DWORD,DWORD,Obj*,void*))vt(dev)[36])
      (dev,128,128,22,0,&off2,0)==0&&off2!=0);
  chk(((LONG(WINAPI*)(Obj,Obj,const void*,Obj,const void*,DWORD))vt(dev)[34])
      (dev,off,0,off2,0,0)==0);
  chk(surf_px(off2,40,40)==0xFFFF0000&&surf_px(off2,8,8)==0);
  /* UpdateSurface rect->point */
  Obj off3=0;
  ((LONG(WINAPI*)(Obj,UINT,UINT,DWORD,DWORD,Obj*,void*))vt(dev)[36])(dev,64,64,22,0,&off3,0);
  LONG pt[2]={10,12};
  chk(((LONG(WINAPI*)(Obj,Obj,const LONG*,Obj,const LONG*))vt(dev)[30])
      (dev,off,rect,off3,pt)==0);
  chk(surf_px(off3,15,17)==0xFFFF0000&&surf_px(off3,5,5)==0);
  /* backbuffer / RT / DS */
  Obj bb=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,Obj*))vt(dev)[18])(dev,0,0,&bb)==0&&bb!=0);
  Obj rt=0;
  chk(((F2p)vt(dev)[38])(dev,0,&rt)==0&&rt==bb);       /* GetRenderTarget */
  chk(((F2)vt(dev)[37])(dev,0,(DWORD)bb)==0);          /* SetRenderTarget */
  chk(((F2)vt(dev)[37])(dev,4,(DWORD)bb)!=0);
  Obj ds=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,DWORD,UINT,DWORD,BOOL,Obj*,void*))vt(dev)[29])
      (dev,640,480,75,0,0,0,&ds,0)==0&&ds!=0);         /* CreateDepthStencilSurface */
  chk(((F1)vt(dev)[39])(dev,(DWORD)ds)==0);            /* SetDepthStencilSurface */
  Obj ds2=0; chk(((F1p)vt(dev)[40])(dev,&ds2)==0&&ds2==ds);
  Obj rt2=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,DWORD,UINT,DWORD,BOOL,Obj*,void*))vt(dev)[28])
      (dev,32,32,22,0,0,1,&rt2,0)==0&&rt2!=0);         /* CreateRenderTarget */
  /* Clear + GetRenderTargetData + GetFrontBufferData */
  typedef LONG(WINAPI*F_clear)(Obj,DWORD,const void*,DWORD,DWORD,float,DWORD);
  typedef LONG(WINAPI*F_present)(Obj,const void*,const void*,HWND,const void*);
  ((F0)vt(dev)[41])(dev);
  ((F_clear)vt(dev)[43])(dev,0,0,1|2|4,0xFF000080,1.0f,0);
  ((F0)vt(dev)[42])(dev);
  ((F_present)vt(dev)[17])(dev,0,0,0,0);
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,DWORD,DWORD,Obj*,void*))vt(dev)[36])
      (dev,640,480,22,0,&big,0)==0&&big!=0);
  chk(((LONG(WINAPI*)(Obj,Obj,Obj))vt(dev)[32])(dev,bb,big)==0);
  chk(surf_px(big,100,100)==0xFF000080);
  chk(((LONG(WINAPI*)(Obj,Obj,Obj))vt(dev)[32])(dev,bb,off)!=0); /* size mismatch */
  chk(((LONG(WINAPI*)(Obj,UINT,Obj))vt(dev)[33])(dev,0,big)==0);
  chk(surf_px(big,100,100)==0xFF000080);
  /* sampler state + TSS mirror */
  DWORD v=0xdead;
  chk(((F3)vt(dev)[69])(dev,0,5,2)==0);                /* SetSamplerState MAGFILTER */
  chk(((F3p)vt(dev)[68])(dev,0,5,&v)==0&&v==2);
  v=0xdead; chk(((F3p)vt(dev)[66])(dev,0,16,&v)==0&&v==2); /* TSS MAGFILTER mirror */
  chk(((F3)vt(dev)[67])(dev,0,13,3)==0);               /* TSS ADDRESSU */
  v=0xdead; chk(((F3p)vt(dev)[68])(dev,0,1,&v)==0&&v==3);  /* sampler mirror */
  chk(((F3)vt(dev)[69])(dev,16,5,2)!=0);
  /* scissor / swvp / npatch */
  LONG sc[4]={10,20,600,400},sc2[4]={0,0,0,0};
  chk(((F1p)vt(dev)[75])(dev,sc)==0&&((F1p)vt(dev)[76])(dev,sc2)==0&&
      sc2[0]==10&&sc2[3]==400);
  chk(((F1)vt(dev)[77])(dev,1)==0&&((BOOL(WINAPI*)(Obj))vt(dev)[78])(dev)==1);
  chk(((LONG(WINAPI*)(Obj,float))vt(dev)[79])(dev,2.5f)==0);
  { float n=((float(WINAPI*)(Obj))vt(dev)[80])(dev); chk(n>2.4f&&n<2.6f); }
  /* texture Set/Get order (65 set, 64 get) */
  Obj tex=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,UINT,DWORD,DWORD,DWORD,Obj*,void*))vt(dev)[23])
      (dev,16,16,1,0,22,0,&tex,0)==0&&tex!=0);
  chk(((F2)vt(dev)[65])(dev,0,(DWORD)tex)==0);
  Obj tex2=0; chk(((F2p)vt(dev)[64])(dev,0,&tex2)==0&&tex2==tex);
  ((F2)vt(dev)[65])(dev,0,0);
  DWORD passes=0; chk(((F1p)vt(dev)[70])(dev,&passes)==0&&passes>=1);
  /* palette */
  static DWORD pal[256]; for(i=0;i<256;i++)pal[i]=0xFF000000|(DWORD)i;
  chk(((LONG(WINAPI*)(Obj,UINT,const DWORD*))vt(dev)[71])(dev,3,pal)==0);
  chk(((F1)vt(dev)[73])(dev,3)==0);
  v=0xdead; chk(((F1p)vt(dev)[74])(dev,&v)==0&&v==3);
  /* clip status */
  DWORD cs[2]={0x1234,0x5678},cs2[2]={0,0};
  chk(((F1p)vt(dev)[62])(dev,cs)==0&&((F1p)vt(dev)[63])(dev,cs2)==0&&cs2[0]==0x1234);
  /* vertex declaration -> FVF */
  static const unsigned char elems[24]={
    0,0, 0,0, 3,0,9,0,      /* POSITIONT FLOAT4 */
    0,0, 16,0, 4,0,10,0,    /* COLOR0 D3DCOLOR */
    0xFF,0, 0,0, 17,0,0,0}; /* END */
  Obj decl=0;
  chk(((LONG(WINAPI*)(Obj,const void*,Obj*))vt(dev)[86])(dev,elems,&decl)==0&&decl!=0);
  chk(((F1)vt(dev)[87])(dev,(DWORD)decl)==0);
  v=0; chk(((F1p)vt(dev)[90])(dev,&v)==0&&v==0x44);    /* GetFVF from decl */
  Obj decl2=0; chk(((F1p)vt(dev)[88])(dev,&decl2)==0&&decl2==decl);
  DWORD nelem=0;
  chk(((LONG(WINAPI*)(Obj,void*,DWORD*))vt(decl)[4])(decl,0,&nelem)==0&&nelem==3);
  chk(((F1)vt(dev)[89])(dev,0x44)==0);                 /* SetFVF */
  /* vertex shader object + constants F/I/B */
  static const DWORD vsfunc[2]={0xFFFE0200,0x0000FFFF};
  Obj vs=0;
  chk(((LONG(WINAPI*)(Obj,const DWORD*,Obj*))vt(dev)[91])(dev,vsfunc,&vs)==0&&vs!=0);
  chk(((F1)vt(dev)[92])(dev,(DWORD)vs)==0);
  Obj vs2=0; chk(((F1p)vt(dev)[93])(dev,&vs2)==0&&vs2==vs);
  float cf[4]={1.5f,-2.5f,3.5f,4.5f},cf2[4]={0,0,0,0};
  chk(((LONG(WINAPI*)(Obj,DWORD,const float*,DWORD))vt(dev)[94])(dev,200,cf,1)==0);
  chk(((LONG(WINAPI*)(Obj,DWORD,float*,DWORD))vt(dev)[95])(dev,200,cf2,1)==0&&cf2[1]==-2.5f);
  int ci[4]={7,-8,9,-10},ci2[4]={0,0,0,0};
  chk(((LONG(WINAPI*)(Obj,DWORD,const int*,DWORD))vt(dev)[96])(dev,3,ci,1)==0);
  chk(((LONG(WINAPI*)(Obj,DWORD,int*,DWORD))vt(dev)[97])(dev,3,ci2,1)==0&&ci2[2]==9);
  BOOL cb[2]={1,0},cb2[2]={0,1};
  chk(((LONG(WINAPI*)(Obj,DWORD,const BOOL*,DWORD))vt(dev)[98])(dev,5,cb,2)==0);
  chk(((LONG(WINAPI*)(Obj,DWORD,BOOL*,DWORD))vt(dev)[99])(dev,5,cb2,2)==0&&cb2[0]==1&&cb2[1]==0);
  DWORD fsize=0;
  chk(((LONG(WINAPI*)(Obj,void*,DWORD*))vt(vs)[4])(vs,0,&fsize)==0&&fsize==8);
  chk(((F1)vt(dev)[92])(dev,0)==0);
  /* pixel shader object + constants */
  static const DWORD psfunc[2]={0xFFFF0200,0x0000FFFF};
  Obj ps=0;
  chk(((LONG(WINAPI*)(Obj,const DWORD*,Obj*))vt(dev)[106])(dev,psfunc,&ps)==0&&ps!=0);
  chk(((F1)vt(dev)[107])(dev,(DWORD)ps)==0);
  Obj ps2=0; chk(((F1p)vt(dev)[108])(dev,&ps2)==0&&ps2==ps);
  chk(((LONG(WINAPI*)(Obj,DWORD,const float*,DWORD))vt(dev)[109])(dev,100,cf,1)==0);
  cf2[0]=0; chk(((LONG(WINAPI*)(Obj,DWORD,float*,DWORD))vt(dev)[110])(dev,100,cf2,1)==0&&cf2[0]==1.5f);
  chk(((LONG(WINAPI*)(Obj,DWORD,const int*,DWORD))vt(dev)[111])(dev,2,ci,1)==0);
  ci2[0]=0; chk(((LONG(WINAPI*)(Obj,DWORD,int*,DWORD))vt(dev)[112])(dev,2,ci2,1)==0&&ci2[0]==7);
  chk(((LONG(WINAPI*)(Obj,DWORD,const BOOL*,DWORD))vt(dev)[113])(dev,1,cb,2)==0);
  cb2[0]=0; chk(((LONG(WINAPI*)(Obj,DWORD,BOOL*,DWORD))vt(dev)[114])(dev,1,cb2,2)==0&&cb2[0]==1);
  ((F1)vt(dev)[107])(dev,0);
  /* state blocks as objects */
  ((F2)vt(dev)[57])(dev,7,0);                          /* ZENABLE=0 */
  Obj sb=0;
  chk(((LONG(WINAPI*)(Obj,DWORD,Obj*))vt(dev)[59])(dev,1,&sb)==0&&sb!=0);
  ((F2)vt(dev)[57])(dev,7,1);
  chk(((F0)vt(sb)[4])(sb)==0);                         /* Apply */
  v=0xdead; chk(((F2p)vt(dev)[58])(dev,7,&v)==0&&v==0);
  chk(((F0)vt(dev)[60])(dev)==0);                      /* BeginStateBlock */
  ((F2)vt(dev)[57])(dev,7,1);
  Obj sb2=0;
  chk(((F1p)vt(dev)[61])(dev,&sb2)==0&&sb2!=0);        /* EndStateBlock */
  ((F2)vt(dev)[57])(dev,7,0);
  chk(((F0)vt(sb2)[4])(sb2)==0);
  v=0xdead; chk(((F2p)vt(dev)[58])(dev,7,&v)==0&&v==1);
  /* query EVENT */
  Obj q=0;
  chk(((LONG(WINAPI*)(Obj,DWORD,Obj*))vt(dev)[118])(dev,14,&q)==0&&q!=0);
  chk(((DWORD(WINAPI*)(Obj))vt(q)[4])(q)==14);
  chk(((DWORD(WINAPI*)(Obj))vt(q)[5])(q)==4);
  DWORD qv=0;
  chk(((LONG(WINAPI*)(Obj,void*,DWORD,DWORD))vt(q)[7])(q,&qv,4,0)==1); /* S_FALSE pre-issue */
  chk(((F1)vt(q)[6])(q,1)==0);                         /* Issue END */
  chk(((LONG(WINAPI*)(Obj,void*,DWORD,DWORD))vt(q)[7])(q,&qv,4,0)==0&&qv==1);
  /* vertex buffer + stream + ProcessVertices */
  Obj vb=0,dvb=0,svb=0;
  chk(((LONG(WINAPI*)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*))vt(dev)[26])
      (dev,60,0,0x44,0,&vb,0)==0&&vb!=0);
  void*mem=0;
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,void**,DWORD))vt(vb)[11])(vb,0,0,&mem,0)==0&&mem!=0);
  { float*tv=(float*)mem; DWORD*tc=(DWORD*)mem;
    tv[0]=320;tv[1]=80;tv[2]=0.5f;tv[3]=1;tc[4]=0xFF00FF00;
    tv[5]=520;tv[6]=400;tv[7]=0.5f;tv[8]=1;tc[9]=0xFF00FF00;
    tv[10]=120;tv[11]=400;tv[12]=0.5f;tv[13]=1;tc[14]=0xFF00FF00; }
  ((F0)vt(vb)[12])(vb);
  chk(((LONG(WINAPI*)(Obj,UINT,Obj,UINT,UINT))vt(dev)[100])(dev,0,vb,0,20)==0);
  Obj vb2=0; UINT soff=99,stride=99;
  chk(((LONG(WINAPI*)(Obj,UINT,Obj*,UINT*,UINT*))vt(dev)[101])(dev,0,&vb2,&soff,&stride)==0&&
      vb2==vb&&soff==0&&stride==20);
  chk(((LONG(WINAPI*)(Obj,UINT,UINT))vt(dev)[102])(dev,0,1)==0);
  v=0; chk(((LONG(WINAPI*)(Obj,UINT,DWORD*))vt(dev)[103])(dev,0,&v)==0&&v==1);
  chk(((F1)vt(dev)[104])(dev,0)==0);
  Obj ib=1; chk(((F1p)vt(dev)[105])(dev,&ib)==0&&ib==0);
  /* ProcessVertices: XYZ+DIFFUSE -> XYZRHW+DIFFUSE */
  ((LONG(WINAPI*)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*))vt(dev)[26])(dev,48,0,0x42,0,&svb,0);
  mem=0; ((LONG(WINAPI*)(Obj,UINT,UINT,void**,DWORD))vt(svb)[11])(svb,0,0,&mem,0);
  { float*tv=(float*)mem; DWORD*tc=(DWORD*)mem;
    tv[0]=-0.5f;tv[1]=-0.5f;tv[2]=0.5f;tc[3]=0xFF112233;
    tv[4]=0.5f;tv[5]=0.5f;tv[6]=0.5f;tc[7]=0xFF445566;
    tv[8]=0;tv[9]=0;tv[10]=0.5f;tc[11]=0xFF778899; }
  ((F0)vt(svb)[12])(svb);
  ((LONG(WINAPI*)(Obj,UINT,DWORD,DWORD,DWORD,Obj*,void*))vt(dev)[26])(dev,60,0,0x44,0,&dvb,0);
  ((F1)vt(dev)[89])(dev,0x42);
  ((LONG(WINAPI*)(Obj,UINT,Obj,UINT,UINT))vt(dev)[100])(dev,0,svb,0,16);
  chk(((LONG(WINAPI*)(Obj,UINT,UINT,UINT,Obj,Obj,DWORD))vt(dev)[85])
      (dev,0,0,3,dvb,0,0)==0);
  mem=0; ((LONG(WINAPI*)(Obj,UINT,UINT,void**,DWORD))vt(dvb)[11])(dvb,0,0,&mem,0);
  { float*tv=(float*)mem; DWORD*tc=(DWORD*)mem;
    chk(tv[0]>150&&tv[0]<170&&tv[1]>350&&tv[1]<370&&tc[4]==0xFF112233); }
  ((F0)vt(dvb)[12])(dvb);

  /* caps + Direct3DCreate9Ex */
  { static DWORD caps[76]; int i; for(i=0;i<76;i++)caps[i]=0xDEAD;
    chk(((LONG(WINAPI*)(Obj,void*))vt(dev)[7])(dev,caps)==0);
    chk(caps[0]==1&&caps[22]==4096&&caps[23]==4096&&caps[37]==8&&caps[38]==8);
    chk(caps[44]==1048575&&caps[46]==16&&caps[48]==0&&caps[50]==0&&caps[58]==1);
    chk(caps[10]==0xFF&&caps[36]==0x03FFFFFF); }
  { typedef LONG(WINAPI*Create9Ex)(UINT,Obj*);
    Create9Ex create9ex=dll?(Create9Ex)GetProcAddress(dll,"Direct3DCreate9Ex"):0;
    chk(create9ex!=0);
    Obj d3dex=0; chk(create9ex&&create9ex(32,&d3dex)==0&&d3dex!=0);
    if(d3dex){
      chk(((UINT(WINAPI*)(Obj,UINT,const void*))vt(d3dex)[17])(d3dex,0,0)==1);
      DWORD em[5]={0,0,0,0,0};
      chk(((LONG(WINAPI*)(Obj,UINT,const void*,UINT,void*))vt(d3dex)[18])(d3dex,0,0,0,em)==0&&em[0]==640&&em[1]==480&&em[3]==22);
      DWORD rot=0; DWORD dmex[5]={0,0,0,0,0};
      chk(((LONG(WINAPI*)(Obj,UINT,void*,void*))vt(d3dex)[19])(d3dex,0,dmex,&rot)==0&&rot==1);
      DWORD luid[2]={9,9};
      chk(((LONG(WINAPI*)(Obj,UINT,void*))vt(d3dex)[21])(d3dex,0,luid)==0&&luid[0]==0&&luid[1]==0);
      Obj devx=0; static DWORD ppx[14];
      chk(((LONG(WINAPI*)(Obj,UINT,UINT,HWND,DWORD,DWORD*,void*,Obj*))vt(d3dex)[20])
          (d3dex,0,1,hwnd,0x40,ppx,0,&devx)==0&&devx!=0);
      if(devx){
        UINT lat=0;
        chk(((LONG(WINAPI*)(Obj,UINT*))vt(devx)[127])(devx,&lat)==0&&lat==1);
        chk(((F1)vt(devx)[126])(devx,2)==0);
        chk(((F0)vt(devx)[128])(devx)==0);
        DWORD dm2[4]={0,0,0,0}; DWORD rot2=0;
        chk(((LONG(WINAPI*)(Obj,UINT,void*,void*))vt(devx)[133])(devx,0,dm2,&rot2)==0&&dm2[0]==640&&rot2==1);
      }
    } }
  /* draw loop: navy (or red on fail) + green triangle */
  ((F1)vt(dev)[89])(dev,0x44);
  ((LONG(WINAPI*)(Obj,UINT,Obj,UINT,UINT))vt(dev)[100])(dev,0,vb,0,20);
  ((F2)vt(dev)[57])(dev,174,0);                        /* scissor test off */
  DWORD bg=g_fail?0xFFFF0000:0xFF000080;
  int f;
  for(f=0;f<60;f++){
    MSG msg; while(PeekMessageA(&msg,0,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessageA(&msg);}
    ((F0)vt(dev)[41])(dev);
    ((F_clear)vt(dev)[43])(dev,0,0,1|2|4,bg,1.0f,0);
    ((LONG(WINAPI*)(Obj,DWORD,UINT,UINT))vt(dev)[81])(dev,4,0,1);
    ((F0)vt(dev)[42])(dev);
    ((F_present)vt(dev)[17])(dev,0,0,0,0);
    Sleep(50);
  }
  return g_fail;
}
