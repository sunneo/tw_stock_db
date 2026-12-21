
typedef unsigned long DWORD; typedef long LONG; typedef int BOOL;
typedef void* HANDLE; typedef void* HWND; typedef void* HDC; typedef unsigned char BYTE;
#define WINAPI __stdcall
#define NULL ((void*)0)
__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) HANDLE WINAPI GetModuleHandleA(const char*);
__declspec(dllimport) void* WINAPI GetProcAddress(HANDLE,const char*);
__declspec(dllimport) HWND WINAPI WindowFromDC(HDC);
__declspec(dllimport) BOOL WINAPI GetClientRect(HWND,LONG*);
__declspec(dllimport) int WINAPI StretchDIBits(HDC,int,int,int,int,int,int,int,int,const void*,const void*,DWORD,DWORD);
typedef struct { float x,y,z,r,g,b,a,s,t,fog; } Vert;
typedef struct { DWORD id; int w,h; BYTE* rgba; int wrapS,wrapT,minF,magF; } Tex;
typedef struct {
  HDC hdc; int w,h; DWORD* fb;
  float cr,cg,cb,ca; float vr,vg,vb,va;
  int vx,vy,vw,vh; int mode; int nv; Vert verts[8192];
  float mv[16], proj[16], tex[16];
  float mvStack[32][16], projStack[8][16];
  int mvTop, projTop, mmode;
  float* zb; int depthTest, depthFunc, depthMask;
  float clearDepth, depthNear, depthFar;
  float cs,ct; int tex2d; Tex texs[16]; int boundTex;
  int blend, blendSrc, blendDst, alphaTest, alphaFunc; float alphaRef;
  BYTE* sb; int stencilTest, stencilFunc, stencilRef, clearStencil;
  DWORD stencilMask, stencilWriteMask; int stencilOpSFail, stencilOpDFail, stencilOpDPass;
  int scissorTest, scx, scy, scw, sch; int cmask[4];
  int fog, fogMode; float fogDensity, fogStart, fogEnd, fogColor[4];
} Ctx;
static Ctx* g_cur;
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }
static int clamp255(float f){ int v=(int)(f*255.0f+0.5f); return v<0?0:(v>255?255:v); }
static DWORD pack(float r,float g,float b){ return (DWORD)clamp255(b)|((DWORD)clamp255(g)<<8)|((DWORD)clamp255(r)<<16)|0xFF000000u; }
static DWORD pack4(float r,float g,float b,float a){ return (DWORD)clamp255(b)|((DWORD)clamp255(g)<<8)|((DWORD)clamp255(r)<<16)|((DWORD)clamp255(a)<<24); }

static void mat_ident(float*m){ int i; for(i=0;i<16;i++)m[i]=(i%5==0)?1.0f:0.0f; }
static void mat_copy(float*d,const float*s){ int i; for(i=0;i<16;i++)d[i]=s[i]; }
static void mat_mul(float*o,const float*a,const float*b){
  float t[16]; int c,r,k;
  for(c=0;c<4;c++)for(r=0;r<4;r++){ float s=0; for(k=0;k<4;k++)s+=a[k*4+r]*b[c*4+k]; t[c*4+r]=s; }
  mat_copy(o,t);
}
static float* cur_mat(Ctx*c){
  if(c->mmode==0x1701)return c->proj;
  if(c->mmode==0x1702)return c->tex;
  return c->mv;
}
static void mat_post(Ctx*c,const float*m){ float*cur=cur_mat(c); mat_mul(cur,cur,m); }
static float fsqrt_(float x){ float y=x>1?x:1.0f; int i; if(x<=0)return 0;
  for(i=0;i<24;i++)y=0.5f*(y+x/y); return y; }
static float fsin_(float x){
  const float PI=3.14159265358979f;
  while(x>PI)x-=2*PI; while(x<-PI)x+=2*PI;
  float x2=x*x;
  return x*(1+x2*(-1.0f/6+x2*(1.0f/120+x2*(-1.0f/5040+x2*(1.0f/362880)))));
}
static float fcos_(float x){
  const float PI=3.14159265358979f;
  while(x>PI)x-=2*PI; while(x<-PI)x+=2*PI;
  float x2=x*x;
  return 1+x2*(-0.5f+x2*(1.0f/24+x2*(-1.0f/720+x2*(1.0f/40320))));
}
static void ctx_mat_init(Ctx*c){
  mat_ident(c->mv); mat_ident(c->proj); mat_ident(c->tex);
  c->mvTop=0; c->projTop=0; c->mmode=0x1700;
}
BOOL WINAPI DllMain(HANDLE h,DWORD reason,void* r){ (void)h;(void)reason;(void)r; return 1; }
static void ctx_size(Ctx*c){
  LONG rc[4]; HWND w=c->hdc?WindowFromDC(c->hdc):NULL;
  int nw=640,nh=480;
  if(w&&GetClientRect(w,rc)&&rc[2]>rc[0]&&rc[3]>rc[1]){ nw=rc[2]-rc[0]; nh=rc[3]-rc[1]; }
  if(nw>4096)nw=4096; if(nh>4096)nh=4096;
  if(!c->fb){ /* keep fb across client-size drift: realloc would wipe cleared frame */
    if(c->fb)HeapFree(GetProcessHeap(),0,c->fb);
  if(c->zb)HeapFree(GetProcessHeap(),0,c->zb);
    c->w=nw;c->h=nh;c->fb=(DWORD*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh*4);
    c->zb=(float*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh*4);
    c->sb=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh);
    c->scx=0;c->scy=0;c->scw=nw;c->sch=nh;
    { int i; for(i=0;i<nw*nh;i++)c->zb[i]=1.0f; }
    c->vw=nw;c->vh=nh;c->vx=0;c->vy=0;
  }
}
HANDLE WINAPI wglCreateContext(HDC hdc){
  Ctx*c=(Ctx*)HeapAlloc(GetProcessHeap(),8,sizeof(Ctx));
  if(!c)return NULL; c->hdc=hdc; c->vr=c->vg=c->vb=1; c->va=1; c->ca=1; c->blendSrc=1; c->blendDst=0; c->alphaFunc=0x0207; c->boundTex=-1; c->depthFunc=0x0201; c->depthMask=1; c->clearDepth=1; c->depthNear=0; c->depthFar=1;
  c->stencilFunc=0x0207; c->stencilMask=0xFF; c->stencilWriteMask=0xFF;
  c->stencilOpSFail=c->stencilOpDFail=c->stencilOpDPass=0x1E00;
  c->cmask[0]=c->cmask[1]=c->cmask[2]=c->cmask[3]=1;
  c->fogMode=0x0800; c->fogDensity=1; c->fogStart=0; c->fogEnd=1;
  c->fogColor[0]=c->fogColor[1]=c->fogColor[2]=c->fogColor[3]=0; ctx_mat_init(c); ctx_size(c);
  return (HANDLE)c;
}
BOOL WINAPI wglMakeCurrent(HDC hdc,HANDLE ctx){
  g_cur=(Ctx*)ctx; if(g_cur){ if(hdc)g_cur->hdc=hdc; ctx_size(g_cur); }
  return 1;
}
BOOL WINAPI wglDeleteContext(HANDLE ctx){
  Ctx*c=(Ctx*)ctx; if(!c)return 0;
  if(g_cur==c)g_cur=NULL;
  if(c->fb)HeapFree(GetProcessHeap(),0,c->fb);
  HeapFree(GetProcessHeap(),0,c); return 1;
}
HANDLE WINAPI wglGetCurrentContext(void){ return (HANDLE)g_cur; }
HDC WINAPI wglGetCurrentDC(void){ return g_cur?g_cur->hdc:NULL; }
BOOL WINAPI wglShareLists(HANDLE a,HANDLE b){ (void)a;(void)b; return 1; }
BOOL WINAPI wglCopyContext(HANDLE a,HANDLE b,DWORD m){ (void)a;(void)b;(void)m; return 1; }
void* WINAPI wglGetProcAddress(const char* name){
  HANDLE m=GetModuleHandleA("opengl32.dll");
  return m?GetProcAddress(m,name):NULL;
}
static void fill_pfd(BYTE*p){
  z(p,40); *(short*)(p+0)=40; *(short*)(p+2)=1;
  *(DWORD*)(p+4)=0x04|0x20|0x01|0x02; /* DRAW_TO_WINDOW|SUPPORT_OPENGL|DOUBLEBUFFER|DRAW_TO_BITMAP */
  p[8]=0; p[9]=32; p[10]=8; p[11]=16; p[12]=8; p[13]=8; p[14]=8; p[15]=0;
  p[23]=24; p[25]=8; p[27]=0; p[33]=0; p[35]=0;
}
int WINAPI wglChoosePixelFormat(HDC hdc,const void* pfd){ (void)hdc;(void)pfd; return 1; }
BOOL WINAPI wglSetPixelFormat(HDC hdc,int fmt,const void* pfd){ (void)hdc;(void)fmt;(void)pfd; return 1; }
int WINAPI wglDescribePixelFormat(HDC hdc,int fmt,DWORD bytes,void* pfd){
  (void)hdc;(void)fmt; if(pfd&&bytes>=40)fill_pfd((BYTE*)pfd); return 1;
}
int WINAPI wglGetPixelFormat(HDC hdc){ (void)hdc; return 1; }
BOOL WINAPI wglSwapBuffers(HDC hdc){
  Ctx*c=g_cur; BYTE bmi[40]; int i;
  if(!c){ return 0; }
  if(hdc)c->hdc=hdc; ctx_size(c);
  if(!c->fb||!c->hdc)return 0;
  z(bmi,40); *(DWORD*)(bmi+0)=40; *(LONG*)(bmi+4)=c->w; *(LONG*)(bmi+8)=-c->h;
  *(short*)(bmi+12)=1; *(short*)(bmi+14)=32;
  i=StretchDIBits(c->hdc,0,0,c->w,c->h,0,0,c->w,c->h,c->fb,bmi,0,0x00CC0020);
  return i!=0;
}
BOOL WINAPI SwapBuffers(HDC hdc){ return wglSwapBuffers(hdc); }
void WINAPI glClearColor(float r,float g,float b,float a){
  if(!g_cur)return; g_cur->cr=r;g_cur->cg=g;g_cur->cb=b;g_cur->ca=a;
}
void WINAPI glClear(DWORD mask){
  Ctx*c=g_cur; int i,n; DWORD px;
  if(!c||!c->fb)return; ctx_size(c);
  n=c->w*c->h;
  px=pack4(c->cr,c->cg,c->cb,c->ca);
  { int x,y; for(y=0;y<c->h;y++)for(x=0;x<c->w;x++){
    int gy=c->h-1-y; i=y*c->w+x;
    if(c->scissorTest&&(x<c->scx||x>=c->scx+c->scw||gy<c->scy||gy>=c->scy+c->sch))continue;
    if(mask&0x4000){ DWORD d=c->fb[i],m=0;
      if(c->cmask[0])m|=0x00FF0000u; if(c->cmask[1])m|=0x0000FF00u;
      if(c->cmask[2])m|=0x000000FFu; if(c->cmask[3])m|=0xFF000000u;
      c->fb[i]=(d&~m)|(px&m); }
    if((mask&0x0100)&&c->zb)c->zb[i]=c->clearDepth;
    if((mask&0x0400)&&c->sb)c->sb[i]=(BYTE)((c->sb[i]&~c->stencilWriteMask)|(c->clearStencil&c->stencilWriteMask));
  } }
}
void WINAPI glViewport(int x,int y,int w,int h){
  if(!g_cur)return; g_cur->vx=x;g_cur->vy=y;g_cur->vw=w;g_cur->vh=h;
}
void WINAPI glColor3f(float r,float g,float b){ if(g_cur){g_cur->vr=r;g_cur->vg=g;g_cur->vb=b;g_cur->va=1;} }
void WINAPI glColor4f(float r,float g,float b,float a){ if(g_cur){g_cur->vr=r;g_cur->vg=g;g_cur->vb=b;g_cur->va=a;} }
void WINAPI glColor3ub(BYTE r,BYTE g,BYTE b){ glColor3f(r/255.0f,g/255.0f,b/255.0f); }
void WINAPI glColor4ub(BYTE r,BYTE g,BYTE b,BYTE a){ glColor4f(r/255.0f,g/255.0f,b/255.0f,a/255.0f); }
void WINAPI glBegin(DWORD mode){ if(g_cur){g_cur->mode=(int)mode;g_cur->nv=0;} }
static float edge(float ax,float ay,float bx,float by,float px,float py){
  return (px-ax)*(by-ay)-(py-ay)*(bx-ax);
}
static float blend_factor(int f,int chan,float sr,float sg,float sb,float sa,
                          float dr,float dg,float db,float da){
  float sc=chan==0?sr:(chan==1?sg:(chan==2?sb:sa));
  float dc=chan==0?dr:(chan==1?dg:(chan==2?db:da));
  switch(f){
    case 0: return 0;
    case 1: return 1;
    case 0x0300: return sc;
    case 0x0301: return 1-sc;
    case 0x0302: return sa;
    case 0x0303: return 1-sa;
    case 0x0304: return da;
    case 0x0305: return 1-da;
    case 0x0306: return dc;
    case 0x0307: return 1-dc;
    case 0x0308: return chan==3?1:(sa<1-da?sa:1-da);
    default: return 1;
  }
}
static void stencil_apply(Ctx*c,int idx,int op){
  int v=c->sb[idx];
  switch(op){
    case 0: v=0; break;
    case 0x1E01: v=c->stencilRef; break;
    case 0x1E02: v=v<255?v+1:255; break;
    case 0x1E03: v=v>0?v-1:0; break;
    case 0x150A: v=~v; break;
    case 0x8507: v=(v+1)&255; break;
    case 0x8508: v=(v-1)&255; break;
    default: return; /* KEEP */
  }
  c->sb[idx]=(BYTE)((c->sb[idx]&~c->stencilWriteMask)|(v&(int)c->stencilWriteMask));
}
static float fexp_neg(float x){ /* exp(-x), x>=0 */
  float t,frac,poly; int n,i; unsigned bits;
  if(x<=0)return 1; if(x>80)return 0;
  t=x*1.4426950408889634f; n=(int)t; frac=t-(float)n; /* exp(-x)=2^-t */
  /* 2^-frac, frac in [0,1): poly fit via exp series on -frac*ln2 */
  { float u=-frac*0.6931471805599453f; poly=1+u*(1+u*(0.5f+u*(0.16666667f+u*(0.041666668f+u*(0.008333334f+u*0.0013888889f))))); }
  bits=(unsigned)(127-n)<<23; { float s; unsigned*u2=&bits; s=*(float*)u2; return poly*s; }
  (void)i;
}
static void plot(Ctx*c,int x,int y,float r,float g,float b,float a,float zndc,float fogd){
  int idx,pass; float dep,old;
  if(x<0||y<0||x>=c->w||y>=c->h)return;
  if(c->scissorTest){ int gy=c->h-1-y;
    if(x<c->scx||x>=c->scx+c->scw||gy<c->scy||gy>=c->scy+c->sch)return; }
  if(c->alphaTest){
    float ref=c->alphaRef;
    switch(c->alphaFunc){
      case 0x0200: pass=0; break;
      case 0x0201: pass=(a<ref); break;
      case 0x0202: pass=(a==ref); break;
      case 0x0203: pass=(a<=ref); break;
      case 0x0204: pass=(a>ref); break;
      case 0x0205: pass=(a!=ref); break;
      case 0x0206: pass=(a>=ref); break;
      default: pass=1; break;
    }
    if(!pass)return;
  }
  idx=y*c->w+x;
  if(c->stencilTest&&c->sb){
    int ref=c->stencilRef&(int)c->stencilMask;
    int cur=c->sb[idx]&(int)c->stencilMask;
    switch(c->stencilFunc){
      case 0x0200: pass=0; break;
      case 0x0201: pass=(ref<cur); break;
      case 0x0202: pass=(ref==cur); break;
      case 0x0203: pass=(ref<=cur); break;
      case 0x0204: pass=(ref>cur); break;
      case 0x0205: pass=(ref!=cur); break;
      case 0x0206: pass=(ref>=cur); break;
      default: pass=1; break;
    }
    if(!pass){ stencil_apply(c,idx,c->stencilOpSFail); return; }
  }
  if(c->depthTest&&c->zb){
    dep=c->depthNear+(c->depthFar-c->depthNear)*(zndc+1)*0.5f;
    if(dep<0)dep=0; if(dep>1)dep=1;
    old=c->zb[idx];
    switch(c->depthFunc){
      case 0x0200: pass=0; break;
      case 0x0202: pass=(dep==old); break;
      case 0x0203: pass=(dep<=old); break;
      case 0x0204: pass=(dep>old); break;
      case 0x0205: pass=(dep!=old); break;
      case 0x0206: pass=(dep>=old); break;
      case 0x0207: pass=1; break;
      default: pass=(dep<old); break;
    }
    if(!pass){ if(c->stencilTest&&c->sb)stencil_apply(c,idx,c->stencilOpDFail); return; }
    if(c->depthMask)c->zb[idx]=dep;
  }
  if(c->stencilTest&&c->sb)stencil_apply(c,idx,c->stencilOpDPass);
  if(c->fog){
    float f,d=fogd<0?0:fogd;
    if(c->fogMode==0x0802){ float den=c->fogEnd-c->fogStart;
      f=(den!=0)?(c->fogEnd-d)/den:(d<c->fogEnd?1:0); }
    else if(c->fogMode==0x0801){ float u=c->fogDensity*d; f=fexp_neg(u*u); }
    else f=fexp_neg(c->fogDensity*d);
    if(f<0)f=0; if(f>1)f=1;
    r=f*r+(1-f)*c->fogColor[0]; g=f*g+(1-f)*c->fogColor[1];
    b=f*b+(1-f)*c->fogColor[2];
  }
  if(c->blend){
    DWORD d=c->fb[idx];
    float dr=((d>>16)&255)/255.0f, dg=((d>>8)&255)/255.0f;
    float db=(d&255)/255.0f, da=((d>>24)&255)/255.0f;
    float o[4]; int k; float s[4];
    s[0]=r;s[1]=g;s[2]=b;s[3]=a;
    for(k=0;k<4;k++)
      o[k]=s[k]*blend_factor(c->blendSrc,k,r,g,b,a,dr,dg,db,da)
          +(k==0?dr:(k==1?dg:(k==2?db:da)))
           *blend_factor(c->blendDst,k,r,g,b,a,dr,dg,db,da);
    { DWORD m=0; if(c->cmask[0])m|=0x00FF0000u; if(c->cmask[1])m|=0x0000FF00u;
      if(c->cmask[2])m|=0x000000FFu; if(c->cmask[3])m|=0xFF000000u;
      c->fb[idx]=(d&~m)|(pack4(o[0],o[1],o[2],o[3])&m); }
  } else {
    DWORD m=0; if(c->cmask[0])m|=0x00FF0000u; if(c->cmask[1])m|=0x0000FF00u;
    if(c->cmask[2])m|=0x000000FFu; if(c->cmask[3])m|=0xFF000000u;
    c->fb[idx]=(c->fb[idx]&~m)|(pack4(r,g,b,a)&m);
  }
}
static float wrapf(float v,int mode){
  int i;
  if(mode==0x2901){ i=(int)v; if(v<0)i--; return v-(float)i; }
  return v<0?0:(v>1?1:v);
}
static int clampi(int v,int n){ return v<0?0:(v>=n?n-1:v); }
static void tex_sample(Ctx*c,float s,float t,float*out){
  Tex*tx; float u,v;
  out[0]=out[1]=out[2]=out[3]=1;
  if(!c->tex2d||c->boundTex<0)return;
  tx=&c->texs[c->boundTex];
  if(!tx->rgba||tx->w<=0||tx->h<=0)return;
  u=wrapf(s,tx->wrapS); v=wrapf(t,tx->wrapT);
  if(tx->magF==0x2601){
    float fx=u*tx->w-0.5f, fy=v*tx->h-0.5f;
    int x0=(int)fx, y0=(int)fy; float ax,ay; int xi,yi,k;
    if(fx<0)x0--; if(fy<0)y0--;
    ax=fx-x0; ay=fy-y0;
    for(k=0;k<4;k++){
      float p00,p10,p01,p11;
      xi=clampi(x0,tx->w); yi=clampi(y0,tx->h); p00=tx->rgba[(yi*tx->w+xi)*4+k]/255.0f;
      xi=clampi(x0+1,tx->w); p10=tx->rgba[(yi*tx->w+xi)*4+k]/255.0f;
      xi=clampi(x0,tx->w); yi=clampi(y0+1,tx->h); p01=tx->rgba[(yi*tx->w+xi)*4+k]/255.0f;
      xi=clampi(x0+1,tx->w); p11=tx->rgba[(yi*tx->w+xi)*4+k]/255.0f;
      out[k]=(p00*(1-ax)+p10*ax)*(1-ay)+(p01*(1-ax)+p11*ax)*ay;
    }
  } else {
    int xi=clampi((int)(u*tx->w),tx->w), yi=clampi((int)(v*tx->h),tx->h);
    BYTE*p=&tx->rgba[(yi*tx->w+xi)*4];
    out[0]=p[0]/255.0f; out[1]=p[1]/255.0f; out[2]=p[2]/255.0f; out[3]=p[3]/255.0f;
  }
}
static void tri(Ctx*c,Vert*a,Vert*b,Vert*d){
  float ax=c->vx+(a->x+1)*0.5f*c->vw, ay=c->h-(c->vy+(a->y+1)*0.5f*c->vh);
  float bx=c->vx+(b->x+1)*0.5f*c->vw, by=c->h-(c->vy+(b->y+1)*0.5f*c->vh);
  float dx=c->vx+(d->x+1)*0.5f*c->vw, dy=c->h-(c->vy+(d->y+1)*0.5f*c->vh);
  float area=edge(ax,ay,bx,by,dx,dy); float invArea; int x,y,x0,x1,y0,y1;
  float mnx=ax<bx?(ax<dx?ax:dx):(bx<dx?bx:dx), mxx=ax>bx?(ax>dx?ax:dx):(bx>dx?bx:dx);
  float mny=ay<by?(ay<dy?ay:dy):(by<dy?by:dy), mxy=ay>by?(ay>dy?ay:dy):(by>dy?by:dy);
  if(area==0)return; invArea=1.0f/area;
  x0=(int)mnx; x1=(int)mxx+1; y0=(int)mny; y1=(int)mxy+1;
  if(x0<0)x0=0; if(y0<0)y0=0; if(x1>c->w)x1=c->w; if(y1>c->h)y1=c->h;
  for(y=y0;y<y1;y++)for(x=x0;x<x1;x++){
    float w0=edge(bx,by,dx,dy,x+0.5f,y+0.5f)*invArea;
    float w1=edge(dx,dy,ax,ay,x+0.5f,y+0.5f)*invArea;
    float w2=1-w0-w1;
    if(w0>=-0.001f&&w1>=-0.001f&&w2>=-0.001f)
      { float tc[4];
        tex_sample(c,w0*a->s+w1*b->s+w2*d->s,w0*a->t+w1*b->t+w2*d->t,tc);
        plot(c,x,y,(w0*a->r+w1*b->r+w2*d->r)*tc[0],(w0*a->g+w1*b->g+w2*d->g)*tc[1],(w0*a->b+w1*b->b+w2*d->b)*tc[2],(w0*a->a+w1*b->a+w2*d->a)*tc[3],w0*a->z+w1*b->z+w2*d->z,w0*a->fog+w1*b->fog+w2*d->fog); }
  }
}
static void line(Ctx*c,Vert*a,Vert*b){
  float ax=c->vx+(a->x+1)*0.5f*c->vw, ay=c->h-(c->vy+(a->y+1)*0.5f*c->vh);
  float bx=c->vx+(b->x+1)*0.5f*c->vw, by=c->h-(c->vy+(b->y+1)*0.5f*c->vh);
  float ddx=bx-ax, ddy=by-ay; float adx=ddx<0?-ddx:ddx, ady=ddy<0?-ddy:ddy;
  int steps=(int)(adx>ady?adx:ady)+1; int i;
  for(i=0;i<=steps;i++){ float t=steps?(float)i/steps:0;
    plot(c,(int)(ax+ddx*t),(int)(ay+ddy*t),a->r+(b->r-a->r)*t,a->g+(b->g-a->g)*t,a->b+(b->b-a->b)*t,a->a+(b->a-a->a)*t,a->z+(b->z-a->z)*t,a->fog+(b->fog-a->fog)*t); }
}
void WINAPI glEnd(void){
  Ctx*c=g_cur; int i; if(!c)return;
  if(c->mode==4){ for(i=0;i+2<c->nv;i+=3)tri(c,&c->verts[i],&c->verts[i+1],&c->verts[i+2]); }
  else if(c->mode==7){ for(i=0;i+3<c->nv;i+=4){tri(c,&c->verts[i],&c->verts[i+1],&c->verts[i+2]);tri(c,&c->verts[i],&c->verts[i+2],&c->verts[i+3]);} }
  else if(c->mode==5){ for(i=0;i+2<c->nv;i++)tri(c,&c->verts[i],&c->verts[i+1],&c->verts[i+2]); }
  else if(c->mode==6){ for(i=1;i+1<c->nv;i++)tri(c,&c->verts[0],&c->verts[i],&c->verts[i+1]); }
  else if(c->mode==1){ for(i=0;i+1<c->nv;i+=2)line(c,&c->verts[i],&c->verts[i+1]); }
  else if(c->mode==3||c->mode==2){ for(i=0;i+1<c->nv;i++)line(c,&c->verts[i],&c->verts[i+1]); }
  else if(c->mode==0){ for(i=0;i<c->nv;i++){ Vert*v=&c->verts[i];
    plot(c,(int)(c->vx+(v->x+1)*0.5f*c->vw),(int)(c->h-(c->vy+(v->y+1)*0.5f*c->vh)),v->r,v->g,v->b,v->a,v->z,v->fog); } }
  c->nv=0;
}
static void vert(float x,float y,float z){
  Ctx*c=g_cur; Vert*v; float ex,ey,ez,ew,cx,cy,cz,cw; const float*m;
  if(!c||c->nv>=8192)return;
  m=c->mv;
  ex=m[0]*x+m[4]*y+m[8]*z+m[12]; ey=m[1]*x+m[5]*y+m[9]*z+m[13];
  ez=m[2]*x+m[6]*y+m[10]*z+m[14]; ew=m[3]*x+m[7]*y+m[11]*z+m[15];
  m=c->proj;
  cx=m[0]*ex+m[4]*ey+m[8]*ez+m[12]*ew; cy=m[1]*ex+m[5]*ey+m[9]*ez+m[13]*ew;
  cz=m[2]*ex+m[6]*ey+m[10]*ez+m[14]*ew; cw=m[3]*ex+m[7]*ey+m[11]*ez+m[15]*ew;
  if(cw!=0){ cx/=cw; cy/=cw; cz/=cw; }
  v=&c->verts[c->nv++]; v->x=cx;v->y=cy;v->z=cz;v->r=c->vr;v->g=c->vg;v->b=c->vb;v->a=c->va;v->s=c->cs;v->t=c->ct;v->fog=(ew!=0)?-(ez/ew):0;
}
void WINAPI glVertex2d(double x,double y){ vert((float)x,(float)y,0); }
void WINAPI glVertex3d(double x,double y,double z){ vert((float)x,(float)y,(float)z); }
void WINAPI glVertex2f(float x,float y){ vert(x,y,0); }
void WINAPI glVertex3f(float x,float y,float z){ vert(x,y,z); }
void WINAPI glVertex2i(int x,int y){ vert((float)x,(float)y,0); }
void WINAPI glVertex3i(int x,int y,int z){ vert((float)x,(float)y,(float)z); }
void WINAPI glTexCoord2f(float s,float t){ if(g_cur){g_cur->cs=s;g_cur->ct=t;} }
void WINAPI glTexCoord2d(double s,double t){ glTexCoord2f((float)s,(float)t); }
void WINAPI glNormal3f(float x,float y,float z){ (void)x;(void)y;(void)z; }
void WINAPI glRasterPos2f(float x,float y){ (void)x;(void)y; }
void WINAPI glFlush(void){}
void WINAPI glFinish(void){}
DWORD WINAPI glGetError(void){ return 0; }
const char* WINAPI glGetString(DWORD name){
  if(name==0x1F00)return "Muse";
  if(name==0x1F01)return "Wine-on-wasm software GL";
  if(name==0x1F02)return "1.1";
  if(name==0x1F03)return "";
  return "";
}
void WINAPI glEnable(DWORD c){ if(!g_cur)return; if(c==0x0B71)g_cur->depthTest=1; else if(c==0x0DE1)g_cur->tex2d=1; else if(c==0x0BE2)g_cur->blend=1; else if(c==0x0BC0)g_cur->alphaTest=1; else if(c==0x0B90)g_cur->stencilTest=1; else if(c==0x0C11)g_cur->scissorTest=1; else if(c==0x0B60)g_cur->fog=1; }
void WINAPI glDisable(DWORD c){ if(!g_cur)return; if(c==0x0B71)g_cur->depthTest=0; else if(c==0x0DE1)g_cur->tex2d=0; else if(c==0x0BE2)g_cur->blend=0; else if(c==0x0BC0)g_cur->alphaTest=0; else if(c==0x0B90)g_cur->stencilTest=0; else if(c==0x0C11)g_cur->scissorTest=0; else if(c==0x0B60)g_cur->fog=0; }
int WINAPI glIsEnabled(DWORD c){ if(!g_cur)return 0; if(c==0x0B71)return g_cur->depthTest; if(c==0x0DE1)return g_cur->tex2d; if(c==0x0BE2)return g_cur->blend; if(c==0x0BC0)return g_cur->alphaTest; if(c==0x0B90)return g_cur->stencilTest; if(c==0x0C11)return g_cur->scissorTest; if(c==0x0B60)return g_cur->fog; return 0; }
void WINAPI glMatrixMode(DWORD m){ if(g_cur)g_cur->mmode=(int)m; }
void WINAPI glLoadIdentity(void){ if(g_cur)mat_ident(cur_mat(g_cur)); }
void WINAPI glLoadMatrixf(const float*m){ if(g_cur&&m)mat_copy(cur_mat(g_cur),m); }
void WINAPI glMultMatrixf(const float*m){ if(g_cur&&m)mat_post(g_cur,m); }
void WINAPI glPushMatrix(void){
  Ctx*c=g_cur; if(!c)return;
  if(c->mmode==0x1701){ if(c->projTop<8)mat_copy(c->projStack[c->projTop++],c->proj); }
  else if(c->mmode!=0x1702){ if(c->mvTop<32)mat_copy(c->mvStack[c->mvTop++],c->mv); }
}
void WINAPI glPopMatrix(void){
  Ctx*c=g_cur; if(!c)return;
  if(c->mmode==0x1701){ if(c->projTop>0)mat_copy(c->proj,c->projStack[--c->projTop]); }
  else if(c->mmode!=0x1702){ if(c->mvTop>0)mat_copy(c->mv,c->mvStack[--c->mvTop]); }
}
void WINAPI glOrtho(double l,double r,double b,double t,double n,double f){
  float m[16]; if(!g_cur)return; mat_ident(m);
  m[0]=(float)(2.0/(r-l)); m[5]=(float)(2.0/(t-b)); m[10]=(float)(-2.0/(f-n));
  m[12]=(float)(-(r+l)/(r-l)); m[13]=(float)(-(t+b)/(t-b)); m[14]=(float)(-(f+n)/(f-n));
  mat_post(g_cur,m);
}
void WINAPI glFrustum(double l,double r,double b,double t,double n,double f){
  float m[16]; if(!g_cur)return; mat_ident(m);
  m[0]=(float)(2*n/(r-l)); m[5]=(float)(2*n/(t-b));
  m[8]=(float)((r+l)/(r-l)); m[9]=(float)((t+b)/(t-b));
  m[10]=(float)(-(f+n)/(f-n)); m[11]=-1; m[14]=(float)(-2*f*n/(f-n)); m[15]=0;
  mat_post(g_cur,m);
}
void WINAPI glTranslatef(float x,float y,float z){
  float m[16]; if(!g_cur)return; mat_ident(m); m[12]=x;m[13]=y;m[14]=z; mat_post(g_cur,m);
}
void WINAPI glTranslated(double x,double y,double z){ glTranslatef((float)x,(float)y,(float)z); }
void WINAPI glScalef(float x,float y,float z){
  float m[16]; if(!g_cur)return; mat_ident(m); m[0]=x;m[5]=y;m[10]=z; mat_post(g_cur,m);
}
void WINAPI glScaled(double x,double y,double z){ glScalef((float)x,(float)y,(float)z); }
void WINAPI glRotatef(float deg,float x,float y,float z){
  float m[16]; float len,cs,sn,t; if(!g_cur)return;
  len=fsqrt_(x*x+y*y+z*z); if(len==0)return; x/=len;y/=len;z/=len;
  cs=fcos_(deg*3.14159265358979f/180.0f); sn=fsin_(deg*3.14159265358979f/180.0f); t=1-cs;
  mat_ident(m);
  m[0]=t*x*x+cs;     m[1]=t*x*y+sn*z;   m[2]=t*x*z-sn*y;
  m[4]=t*x*y-sn*z;   m[5]=t*y*y+cs;     m[6]=t*y*z+sn*x;
  m[8]=t*x*z+sn*y;   m[9]=t*y*z-sn*x;   m[10]=t*z*z+cs;
  mat_post(g_cur,m);
}
void WINAPI glRotated(double a,double x,double y,double z){ glRotatef((float)a,(float)x,(float)y,(float)z); }
void WINAPI glDepthFunc(DWORD f){ if(g_cur)g_cur->depthFunc=(int)f; }
void WINAPI glDepthRange(double n,double f){ if(g_cur){ g_cur->depthNear=(float)n; g_cur->depthFar=(float)f; } }
void WINAPI glBlendFunc(DWORD s,DWORD d){ if(g_cur){g_cur->blendSrc=(int)s;g_cur->blendDst=(int)d;} }
void WINAPI glAlphaFunc(DWORD f,float ref){ if(g_cur){g_cur->alphaFunc=(int)f;g_cur->alphaRef=ref<0?0:(ref>1?1:ref);} }
void WINAPI glShadeModel(DWORD m){(void)m;}
void WINAPI glHint(DWORD a,DWORD b){(void)a;(void)b;}
void WINAPI glPixelStorei(DWORD a,int b){(void)a;(void)b;}
void WINAPI glReadBuffer(DWORD m){(void)m;}
void WINAPI glDrawBuffer(DWORD m){(void)m;}
void WINAPI glScissor(int x,int y,int w,int h){ if(g_cur){g_cur->scx=x;g_cur->scy=y;g_cur->scw=w;g_cur->sch=h;} }
void WINAPI glStencilFunc(DWORD f,int ref,DWORD mask){ if(g_cur){g_cur->stencilFunc=(int)f;g_cur->stencilRef=ref;g_cur->stencilMask=mask;} }
void WINAPI glStencilOp(DWORD sf,DWORD df,DWORD dp){ if(g_cur){g_cur->stencilOpSFail=(int)sf;g_cur->stencilOpDFail=(int)df;g_cur->stencilOpDPass=(int)dp;} }
void WINAPI glStencilMask(DWORD m){ if(g_cur)g_cur->stencilWriteMask=m; }
void WINAPI glClearStencil(int s){ if(g_cur)g_cur->clearStencil=s; }
void WINAPI glFogf(DWORD p,float v){ if(!g_cur)return;
  if(p==0x0B65)g_cur->fogMode=(int)v; else if(p==0x0B62)g_cur->fogDensity=v;
  else if(p==0x0B63)g_cur->fogStart=v; else if(p==0x0B64)g_cur->fogEnd=v; }
void WINAPI glFogi(DWORD p,int v){ glFogf(p,(float)v); }
void WINAPI glFogfv(DWORD p,const float*v){ if(!g_cur||!v)return;
  if(p==0x0B66){ int i; for(i=0;i<4;i++)g_cur->fogColor[i]=v[i]; }
  else glFogf(p,v[0]); }
void WINAPI glFogiv(DWORD p,const int*v){ if(!g_cur||!v)return;
  if(p==0x0B66){ int i; for(i=0;i<4;i++)g_cur->fogColor[i]=(float)v[i]; }
  else glFogf(p,(float)v[0]); }
void WINAPI glClearDepth(double d){ if(g_cur)g_cur->clearDepth=d<0?0:(d>1?1:(float)d); }
void WINAPI glDepthMask(BYTE m){ if(g_cur)g_cur->depthMask=m?1:0; }
void WINAPI glColorMask(BYTE r,BYTE g,BYTE b,BYTE a){ if(g_cur){g_cur->cmask[0]=!!r;g_cur->cmask[1]=!!g;g_cur->cmask[2]=!!b;g_cur->cmask[3]=!!a;} }
void WINAPI glGetIntegerv(DWORD n,int* p){ if(p)*p=(n==0x0D33)?4096:0; }
void WINAPI glGetFloatv(DWORD n,float* p){
  if(!p)return;
  if(g_cur&&n==0x0BA6)mat_copy(p,g_cur->mv);
  else if(g_cur&&n==0x0BA7)mat_copy(p,g_cur->proj);
  else if(g_cur&&n==0x0BA8)mat_copy(p,g_cur->tex);
  else *p=0;
}
void WINAPI glGetDoublev(DWORD n,double* p){
  float t[16]; int i; if(!p)return; glGetFloatv(n,t);
  if(n==0x0BA6||n==0x0BA7||n==0x0BA8){ for(i=0;i<16;i++)p[i]=t[i]; } else *p=0;
}
static Tex* tex_find(Ctx*c,DWORD id,int create){
  int i,free_i=-1;
  for(i=0;i<16;i++){ if(c->texs[i].id==id)return &c->texs[i]; if(!c->texs[i].id&&free_i<0)free_i=i; }
  if(!create||free_i<0)return NULL;
  z(&c->texs[free_i],sizeof(Tex)); c->texs[free_i].id=id;
  c->texs[free_i].wrapS=0x2901; c->texs[free_i].wrapT=0x2901;
  c->texs[free_i].minF=0x2700; c->texs[free_i].magF=0x2601;
  return &c->texs[free_i];
}
static Tex* tex_bound(Ctx*c){
  if(!c)return NULL;
  if(c->boundTex<0){ Tex*t=tex_find(c,0,1); if(t)c->boundTex=(int)(t-c->texs); }
  return c->boundTex>=0?&c->texs[c->boundTex]:NULL;
}
void WINAPI glTexParameteri(DWORD t,DWORD n,int v){
  Tex*tx; (void)t; tx=g_cur?tex_bound(g_cur):NULL; if(!tx)return;
  if(n==0x2802)tx->wrapS=v; else if(n==0x2803)tx->wrapT=v;
  else if(n==0x2801)tx->minF=v; else if(n==0x2800)tx->magF=v;
}
void WINAPI glTexParameterf(DWORD t,DWORD n,float v){ glTexParameteri(t,n,(int)v); }
void WINAPI glTexEnvi(DWORD t,DWORD n,int v){ (void)t;(void)n;(void)v; }
void WINAPI glTexImage2D(DWORD t,int l,int f,int w,int h,int bd,DWORD fm,DWORD ty,const void* p){
  Tex*tx; const BYTE*src=(const BYTE*)p; int i,n,comp=0; (void)t;(void)f;(void)bd;
  if(!g_cur||l!=0||w<=0||h<=0||w>4096||h>4096)return;
  tx=tex_bound(g_cur); if(!tx)return;
  if(fm==0x1908||fm==0x80E1)comp=4;
  else if(fm==0x1907||fm==0x80E0)comp=3;
  else if(fm==0x1909||fm==0x1906)comp=1;
  else return;
  if(ty!=0x1401)return;
  if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba);
  tx->w=w; tx->h=h;
  tx->rgba=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)w*h*4);
  if(!tx->rgba){ tx->w=tx->h=0; return; }
  n=w*h;
  for(i=0;i<n;i++){
    BYTE*dst=&tx->rgba[i*4];
    if(!src){ dst[0]=dst[1]=dst[2]=dst[3]=255; }
    else if(comp==4&&fm==0x80E1){ dst[0]=src[i*4+2];dst[1]=src[i*4+1];dst[2]=src[i*4];dst[3]=src[i*4+3]; }
    else if(comp==4){ dst[0]=src[i*4];dst[1]=src[i*4+1];dst[2]=src[i*4+2];dst[3]=src[i*4+3]; }
    else if(comp==3&&fm==0x80E0){ dst[0]=src[i*3+2];dst[1]=src[i*3+1];dst[2]=src[i*3];dst[3]=255; }
    else if(comp==3){ dst[0]=src[i*3];dst[1]=src[i*3+1];dst[2]=src[i*3+2];dst[3]=255; }
    else { dst[0]=dst[1]=dst[2]=src[i]; dst[3]=255; }
  }
}
void WINAPI glTexSubImage2D(DWORD t,int l,int xo,int yo,int w,int h,DWORD fm,DWORD ty,const void* p){
  Tex*tx; const BYTE*src=(const BYTE*)p; int x,y,comp=0; (void)t;
  if(!g_cur||l!=0||!src||ty!=0x1401)return;
  tx=tex_bound(g_cur); if(!tx||!tx->rgba)return;
  if(fm==0x1908||fm==0x80E1)comp=4; else if(fm==0x1907||fm==0x80E0)comp=3; else return;
  for(y=0;y<h;y++)for(x=0;x<w;x++){
    int dx=xo+x,dy=yo+y; BYTE*dst; const BYTE*s=&src[(y*w+x)*comp];
    if(dx<0||dy<0||dx>=tx->w||dy>=tx->h)continue;
    dst=&tx->rgba[(dy*tx->w+dx)*4];
    if(fm==0x80E1||fm==0x80E0){ dst[0]=s[2];dst[1]=s[1];dst[2]=s[0]; }
    else { dst[0]=s[0];dst[1]=s[1];dst[2]=s[2]; }
    dst[3]=comp==4?s[3]:255;
  }
}
void WINAPI glBindTexture(DWORD t,DWORD id){
  Tex*tx; (void)t; if(!g_cur)return;
  tx=tex_find(g_cur,id,1);
  g_cur->boundTex=tx?(int)(tx-g_cur->texs):-1;
}
int WINAPI glIsTexture(DWORD id){ return (g_cur&&tex_find(g_cur,id,0))?1:0; }
void WINAPI glGenTextures(int n,DWORD* p){ int i; static DWORD next=1; if(p)for(i=0;i<n;i++)p[i]=next++; }
void WINAPI glDeleteTextures(int n,const DWORD* p){
  int i; if(!g_cur||!p)return;
  for(i=0;i<n;i++){ Tex*tx=tex_find(g_cur,p[i],0);
    if(tx){ if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba); z(tx,sizeof(Tex)); } }
}
