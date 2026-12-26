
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
typedef struct { float x,y,z,r,g,b,a,s,t,rr,fog,cw,sr,sg,sb; int edge;
  float us[3],ut[3],ur[3]; } Vert;
typedef struct { DWORD id; DWORD target; int w,h,d; BYTE* rgba; int wrapS,wrapT,wrapR,minF,magF; float border[4];
  int compFmt; BYTE* comp; int compSize;
  int intFmt,cmpMode,cmpFunc,depthMode,genMip;
  int baseLevel,maxLevel; float minLod,maxLod;
  int fwSent; /* 顯示卡轉送：像素已送過宿主 */
  BYTE* mip[12]; int mipW[12],mipH[12]; } Tex; /* GL 1.4 mip levels 1..12 (2D) */
#define TEX_MAX 4096 /* 原本 16：GLQuake 一關就上百張，滿了以後的貼圖全都綁不到 */
typedef struct { int on; float amb[4],dif[4],spec[4],pos[4],spotDir[3];
  float spotExp,spotCut,attC,attL,attQ; } Light;
typedef struct { int op; float f[16]; int i[4]; void* data; } DCmd;
typedef struct { DWORD id; int n,cap,defined; DCmd* cmds; } DList;
typedef struct { int on,order,orderV,dim; float u1,u2,v1,v2;
  float pts[256]; } EvalMap;
typedef struct {
  HDC hdc; int w,h; DWORD* fb;
  float cr,cg,cb,ca; float vr,vg,vb,va;
  int vx,vy,vw,vh; int mode; int nv; Vert verts[8192];
  float mv[16], proj[16], tex[16];
  float mvStack[32][16], projStack[8][16];
  int mvTop, projTop, mmode;
  float* zb; int depthTest, depthFunc, depthMask;
  float clearDepth, depthNear, depthFar;
  float cs,ct,crr; int tex2d,tex3d,texCube; Tex texs[TEX_MAX];
  int texTop; unsigned short texHint[4096]; /* texTop＝用過的最高格＋1；texHint＝編號雜湊→格號＋1，只是捷徑，每次都核對 */
  int boundTex,boundTex3d,boundTexCube;
  int blend, blendSrc, blendDst, blendEq; float blendColor[4];
  int blendSrcA, blendDstA; /* GL 1.4 separate alpha factors */
  float lodBias[4]; /* GL 1.4 TEXTURE_LOD_BIAS per unit */
  float secR,secG,secB; float fogCoordCur; int fogCoordSrc;
  float pointMin,pointMax,pointFade,pointAtt[3];
  int alphaTest, alphaFunc; float alphaRef;
  BYTE* sb; int stencilTest, stencilFunc, stencilRef, clearStencil;
  DWORD stencilMask, stencilWriteMask; int stencilOpSFail, stencilOpDFail, stencilOpDPass;
  int scissorTest, scx, scy, scw, sch; int cmask[4];
  int fog, fogMode; float fogDensity, fogStart, fogEnd, fogColor[4];
  float nx,ny,nz; int lighting, normalizeN, colorMat, localViewer;
  Light lights[8]; float lmAmb[4];
  float mAmb[4],mDif[4],mSpec[4],mEmi[4],mShine;
  struct VArr_ { int on,size,type,stride; const void*ptr; DWORD buf; } vaPos,vaCol,vaTex,vaNorm,vaSec,vaFog;
  struct { DWORD id; BYTE* data; int size,usage,access,mapped; } bufs[64];
  DWORD boundArray,boundElem; /* GL 1.5 VBO bindings */
  struct { DWORD id; unsigned result; int avail; } queries[64];
  DWORD activeQuery; unsigned querySamples; /* GL 1.5 occlusion */
  struct VArr_ vaStack[4][4]; int vaTop;
  float rpX,rpY,rpZ,rpW; int rpValid; float rpR,rpG,rpB,rpA;
  float zoomX,zoomY;
  int unpackAlign,unpackRowLen,unpackSkipPix,unpackSkipRows,unpackLsb,unpackSwap;
  int unpackImgH,unpackSkipImg;
  int packAlign,packRowLen,packSkipPix,packSkipRows,packLsb,packSwap;
  float trScale[4],trBias[4]; float trDepthScale,trDepthBias;
  int trIndexShift,trIndexOffset; int mapColor,mapStencil;
  float mapR[256],mapG[256],mapB[256],mapA[256];
  DWORD mapS[256],mapI[256]; int mapSize[6];
  EvalMap map1[9], map2[9]; int autoNormal, inEval;
  int grid1n, grid2nu, grid2nv;
  float grid1u1,grid1u2,grid2u1,grid2u2,grid2v1,grid2v2;
  DList lists[256]; DWORD listBase, recId; int recMode, replaying, callDepth;
  int renderMode; DWORD* selBuf; int selSize, selPos, selHits;
  int selOverflow, hitPending; float hitMinZ, hitMaxZ;
  DWORD nameStack[64]; int nameDepth;
  float* fbBuf; int fbSize, fbPos, fbType, fbOverflow;
  int polyModeFront, polyModeBack, cullFaceMode, frontFace, cullTest;
  float lineWidth, pointSize; int lineStippleOn, stippleFactor;
  unsigned stipplePattern; int stipplePos;
  int polyStippleOn; BYTE polyStipple[128]; int inPolyFill;
  int logicOpOn, logicOp, shadeModel, edgeFlag; DWORD indexMask;
  int polyOffFill, polyOffLine, polyOffPoint;
  float polyOffFactor, polyOffUnits, polyZOff;
  int flatOverride; float flatR,flatG,flatB,flatA;
  float curIndex, clearIndex;
  int texEnvMode; float texEnvColor[4];
  /* multitexture (GL 1.3): 4 units; unit0 uses legacy fields above,
     units1..3 use these arrays (index unit-1). tex matrix and
     texgen remain unit0-only for now. */
  int activeTex, clientActiveTex;
  float ucs[3],uct[3],ucrr[3];
  int utex2d[3],utex3d[3],utexCube[3];
  int uboundTex[3],uboundTex3d[3],uboundTexCube[3];
  int utexEnvMode[3]; float utexEnvColor[3][4];
  struct VArr_ uvaTex[3];
  /* texture env COMBINE (GL 1.3), per unit */
  int combRgb[4], combAlpha[4];
  int combSrcRgb[4][3], combSrcAlpha[4][3];
  int combOpRgb[4][3], combOpAlpha[4][3];
  float combRgbScale[4], combAlphaScale[4];
  float sampleCoverage; int sampleCoverageInvert;
  int triUact[4]; float triRho[4];
  int texGenOn[4], texGenMode[4]; float texGenPlane[4][4];
  float texGenEyePlane[4][4];
  int fwOff; /* 顯示卡轉送：遇到軟體寫畫面後停用 */
  int fbStale; /* 顯示卡那份比 c->fb 新 */
  int gpuFull; /* 顯示卡那份是完整的目前畫面（讀回過也算），可以直接顯示 */
  DWORD fwId; /* 送給宿主的貼圖編號高 16 位：同一程式開多個內容時各用各的貼圖 */
} Ctx;

/* ---- 顯示卡轉送（預設關；宿主掛了 gfx-idiom/gl_forward.js 才開：它在 0x00f01190 寫魔數並接 int 0xfa） ----
   頂點運算仍在這裡做，只把視窗座標三角形、清除與貼圖排進清單，
   需要畫面內容時由宿主畫完讀回到 fb。格式見 gfx-idiom/gl_forward.js。 */
static void fw_sync(Ctx*c);
typedef DWORD __attribute__((may_alias)) FwWord;
static FwWord *g_fastP; /* 非空＝正在快速路徑的 glBegin／glEnd 之間 */
static int fw_begin(Ctx*c,int mode);
static void fw_submit(Ctx*c);
static int fw_present(Ctx*c);
static void fw_dirty_bound(DWORD target);
static int fw_clear(Ctx*c,DWORD mask);
static int fw_tri(Ctx*c,Vert*a,Vert*b,Vert*d);
static void fw_soft_write(Ctx*c);
static Ctx* g_cur;
/* evaluator caps: MAP1 D92-D98,D99,D9A / MAP2 DB2-DB8,DB9,DBA /
   AUTO_NORMAL D80. Index: 0 normal,1 tex1,2 tex2,3 index,4 color4,
   5 vertex3,6 vertex4,7 tex3,8 tex4. */
static int eval_cap_idx(DWORD cap,int*is2){
  *is2=0;
  if(cap>=0x0D92&&cap<=0x0D98)return (int)(cap-0x0D92);
  if(cap==0x0D99)return 7; if(cap==0x0D9A)return 8;
  *is2=1;
  if(cap>=0x0DB2&&cap<=0x0DB8)return (int)(cap-0x0DB2);
  if(cap==0x0DB9)return 7; if(cap==0x0DBA)return 8;
  return -1; }
static int eval_set_cap(Ctx*c,DWORD cap,int val){
  int is2,idx;
  if(cap==0x0D80){ c->autoNormal=val; return 1; }
  idx=eval_cap_idx(cap,&is2); if(idx<0)return 0;
  if(is2)c->map2[idx].on=val; else c->map1[idx].on=val;
  return 1; }
static int eval_cap_get(Ctx*c,DWORD cap){
  int is2,idx;
  if(cap==0x0D80)return c->autoNormal;
  idx=eval_cap_idx(cap,&is2); if(idx<0)return -1;
  return is2?c->map2[idx].on:c->map1[idx].on; }
static void z(void*p,int n){ BYTE*b=p; int i; for(i=0;i<n;i++)b[i]=0; }

/* ---- display lists (GL 1.1): command recording + replay ----
   COMPILE (0x1300) records only; COMPILE_AND_EXECUTE (0x1301) records
   and executes. Vertex-array draws are expanded at compile time (array
   data dereferenced, per spec); client-state pointers are not stored.
   Texture images are copied into the list. Nested CallList is stored
   as a call and resolved at execution. */
enum { DL_CLEAR=1,DL_CLEARCOLOR,DL_VIEWPORT,DL_COLOR,DL_BEGIN,DL_END,
  DL_VERTEX,DL_TEXCOORD,DL_NORMAL,DL_ENABLE,DL_DISABLE,DL_MATRIXMODE,
  DL_LOADIDENT,DL_LOADMAT,DL_MULTMAT,DL_PUSHMAT,DL_POPMAT,DL_ORTHO,
  DL_FRUSTUM,DL_TRANSLATE,DL_SCALE,DL_ROTATE,DL_DEPTHFUNC,DL_BLENDFUNC,
  DL_ALPHAFUNC,DL_LIGHTFV,DL_LIGHTMODELFV,DL_MATERIALFV,DL_COLORMAT,
  DL_SCISSOR,DL_STENCILFUNC,DL_STENCILOP,DL_STENCILMASK,DL_CLEARSTENCIL,
  DL_FOGF,DL_FOGFV,DL_CLEARDEPTH,DL_DEPTHMASK,DL_COLORMASK,DL_TEXPARAMI,
  DL_BINDTEX,DL_DEPTHRANGE,DL_CALL,DL_SHADEMODEL,DL_TEXENVI,DL_TEXIMAGE,
  DL_TEXSUBIMAGE,DL_RASTERPOS,DL_DRAWPIXELS,DL_BITMAP,DL_COPYPIXELS,
  DL_PIXELZOOM,DL_PIXELSTORE,DL_PIXELTRANSFERF,DL_PIXELTRANSFERI,
  DL_MAP1,DL_MAP2,DL_MAPGRID1,DL_MAPGRID2,DL_EVALCOORD1,DL_EVALCOORD2,
  DL_EVALMESH1,DL_EVALMESH2,DL_EVALPOINT1,DL_EVALPOINT2,
  DL_INITNAMES,DL_LOADNAME,DL_PUSHNAME,DL_POPNAME,DL_PASSTHROUGH,
  DL_POLYMODE,DL_CULLFACE,DL_FRONTFACE,DL_LINEWIDTH,DL_POINTSIZE,
  DL_LINESTIPPLE,DL_POLYOFFSET,DL_EDGEFLAG,DL_LOGICOP,DL_POLYSTIPPLE,
  DL_RECT,DL_INDEXMASK,DL_INDEX,DL_CLEARINDEX,
  DL_TEXENVFV,DL_TEXGENI,DL_TEXGENFV,DL_BLENDCOLOR,DL_BLENDEQ,
  DL_TEXIMAGE3D,DL_TEXSUBIMAGE3D,DL_COPYTEXIMAGE,DL_COPYTEXSUBIMAGE,
  DL_COPYTEXSUBIMAGE3D,DL_ACTIVETEX,DL_MULTITEXCOORD,
  DL_COMPRESSEDTEXIMAGE2D,DL_COMPRESSEDTEXSUBIMAGE2D };
static void vert(float x,float y,float z);
static void vert_w(float x,float y,float z,float w);
void WINAPI glTexEnvfv(DWORD,DWORD,const float*);
void WINAPI glTexGeni(DWORD,DWORD,int);
void WINAPI glTexGenfv(DWORD,DWORD,const float*);
void WINAPI glIndexf(float); void WINAPI glClearIndex(float);
void WINAPI glClear(DWORD); void WINAPI glClearColor(float,float,float,float);
void WINAPI glViewport(int,int,int,int);
void WINAPI glColor4f(float,float,float,float);
void WINAPI glBegin(DWORD); void WINAPI glEnd(void);
void WINAPI glTexCoord2f(float,float); void WINAPI glTexCoord3f(float,float,float);
void WINAPI glActiveTexture(DWORD); void WINAPI glClientActiveTexture(DWORD);
void WINAPI glMultiTexCoord3f(DWORD,float,float,float);
void WINAPI glNormal3f(float,float,float);
void WINAPI glEnable(DWORD); void WINAPI glDisable(DWORD);
void WINAPI glMatrixMode(DWORD); void WINAPI glLoadIdentity(void);
void WINAPI glLoadMatrixf(const float*); void WINAPI glMultMatrixf(const float*);
void WINAPI glPushMatrix(void); void WINAPI glPopMatrix(void);
void WINAPI glOrtho(double,double,double,double,double,double);
void WINAPI glFrustum(double,double,double,double,double,double);
void WINAPI glTranslatef(float,float,float);
void WINAPI glScalef(float,float,float);
void WINAPI glRotatef(float,float,float,float);
void WINAPI glDepthFunc(DWORD); void WINAPI glBlendFunc(DWORD,DWORD);
void WINAPI glBlendColor(float,float,float,float);
void WINAPI glBlendEquation(DWORD);
void WINAPI glAlphaFunc(DWORD,float);
void WINAPI glLightfv(DWORD,DWORD,const float*);
void WINAPI glLightModelfv(DWORD,const float*);
void WINAPI glMaterialfv(DWORD,DWORD,const float*);
void WINAPI glColorMaterial(DWORD,DWORD);
void WINAPI glScissor(int,int,int,int);
void WINAPI glStencilFunc(DWORD,int,DWORD);
void WINAPI glStencilOp(DWORD,DWORD,DWORD);
void WINAPI glStencilMask(DWORD); void WINAPI glClearStencil(int);
void WINAPI glFogf(DWORD,float); void WINAPI glFogfv(DWORD,const float*);
void WINAPI glClearDepth(double); void WINAPI glDepthMask(BYTE);
void WINAPI glColorMask(BYTE,BYTE,BYTE,BYTE);
void WINAPI glTexParameteri(DWORD,DWORD,int);
void WINAPI glBindTexture(DWORD,DWORD);
void WINAPI glDepthRange(double,double);
void WINAPI glShadeModel(DWORD); void WINAPI glTexEnvi(DWORD,DWORD,int);
void WINAPI glTexImage2D(DWORD,int,int,int,int,int,DWORD,DWORD,const void*);
void WINAPI glTexSubImage2D(DWORD,int,int,int,int,int,DWORD,DWORD,const void*);
void WINAPI glTexImage3D(DWORD,int,int,int,int,int,int,DWORD,DWORD,const void*);
void WINAPI glTexSubImage3D(DWORD,int,int,int,int,int,int,int,DWORD,DWORD,const void*);
void WINAPI glCopyTexImage2D(DWORD,int,DWORD,int,int,int,int,int);
void WINAPI glCopyTexSubImage2D(DWORD,int,int,int,int,int,int,int);
void WINAPI glCopyTexSubImage3D(DWORD,int,int,int,int,int,int,int,int);
void WINAPI glCompressedTexImage2D(DWORD,int,DWORD,int,int,int,int,const void*);
void WINAPI glCompressedTexSubImage2D(DWORD,int,int,int,int,int,DWORD,int,const void*);
void WINAPI glCallList(DWORD);
void WINAPI glRasterPos4f(float,float,float,float);
void WINAPI glDrawPixels(int,int,DWORD,DWORD,const void*);
void WINAPI glBitmap(int,int,float,float,float,float,const BYTE*);
void WINAPI glCopyPixels(int,int,int,int,DWORD);
void WINAPI glPixelZoom(float,float);
void WINAPI glPixelStorei(DWORD,int);
void WINAPI glPixelTransferf(DWORD,float);
void WINAPI glPixelTransferi(DWORD,int);
void WINAPI glMap1f(DWORD,float,float,int,int,const float*);
void WINAPI glMap2f(DWORD,float,float,int,int,float,float,int,int,const float*);
void WINAPI glMapGrid1f(int,float,float);
void WINAPI glMapGrid2f(int,float,float,int,float,float);
void WINAPI glEvalCoord1f(float); void WINAPI glEvalCoord2f(float,float);
void WINAPI glEvalMesh1(DWORD,int,int);
void WINAPI glEvalMesh2(DWORD,int,int,int,int);
void WINAPI glEvalPoint1(int); void WINAPI glEvalPoint2(int,int);
void WINAPI glInitNames(void); void WINAPI glLoadName(DWORD);
void WINAPI glPushName(DWORD); void WINAPI glPopName(void);
void WINAPI glPassThrough(float);
void WINAPI glPolygonMode(DWORD,DWORD); void WINAPI glCullFace(DWORD);
void WINAPI glFrontFace(DWORD); void WINAPI glLineWidth(float);
void WINAPI glPointSize(float); void WINAPI glLineStipple(int,unsigned short);
void WINAPI glPolygonOffset(float,float); void WINAPI glEdgeFlag(BYTE);
void WINAPI glLogicOp(DWORD); void WINAPI glPolygonStipple(const BYTE*);
void WINAPI glRectf(float,float,float,float);
void WINAPI glIndexMask(DWORD);
static DList* dl_find(Ctx*c,DWORD id){
  int i; if(!id)return NULL;
  for(i=0;i<256;i++)if(c->lists[i].id==id)return &c->lists[i];
  return NULL;
}
static DList* dl_slot(Ctx*c,DWORD id){
  DList*L=dl_find(c,id); int i;
  if(L)return L;
  for(i=0;i<256;i++)if(!c->lists[i].id){ c->lists[i].id=id; return &c->lists[i]; }
  return NULL;
}
static void dl_free_cmds(DList*L){
  int i;
  if(L->cmds){ for(i=0;i<L->n;i++)if(L->cmds[i].data)
      HeapFree(GetProcessHeap(),0,L->cmds[i].data);
    HeapFree(GetProcessHeap(),0,L->cmds); }
  L->cmds=NULL; L->n=0; L->cap=0;
}
static int dl_recording(Ctx*c){ return c&&c->recId&&!c->replaying; }
static int dl_skip(void){ Ctx*c=g_cur;
  return dl_recording(c)&&c->recMode==0x1300; }
static DCmd* dl_rec(int op){
  Ctx*c=g_cur; DList*L; DCmd*cmd;
  if(!dl_recording(c))return NULL;
  L=dl_find(c,c->recId); if(!L)return NULL;
  if(L->n>=L->cap){ int nc=L->cap?L->cap*2:64; DCmd*nm; int i;
    nm=(DCmd*)HeapAlloc(GetProcessHeap(),8,(DWORD)nc*sizeof(DCmd));
    if(!nm)return NULL;
    for(i=0;i<L->n;i++)nm[i]=L->cmds[i];
    if(L->cmds)HeapFree(GetProcessHeap(),0,L->cmds);
    L->cmds=nm; L->cap=nc; }
  cmd=&L->cmds[L->n++]; z(cmd,sizeof(DCmd)); cmd->op=op; return cmd;
}
static void dl_exec(Ctx*c,DWORD id){
  DList*L=dl_find(c,id); int k;
  if(!L||!L->defined||c->callDepth>=64)return;
  c->replaying++; c->callDepth++;
  for(k=0;k<L->n;k++){ DCmd*d=&L->cmds[k]; float*f=d->f; int*i=d->i;
    switch(d->op){
    case DL_CLEAR: glClear((DWORD)i[0]); break;
    case DL_CLEARCOLOR: glClearColor(f[0],f[1],f[2],f[3]); break;
    case DL_VIEWPORT: glViewport(i[0],i[1],i[2],i[3]); break;
    case DL_COLOR: glColor4f(f[0],f[1],f[2],f[3]); break;
    case DL_BEGIN: glBegin((DWORD)i[0]); break;
    case DL_END: glEnd(); break;
    case DL_VERTEX: vert_w(f[0],f[1],f[2],f[3]); break;
    case DL_TEXCOORD: glTexCoord3f(f[0],f[1],f[2]); break;
    case DL_ACTIVETEX: glActiveTexture((DWORD)i[0]); break;
    case DL_MULTITEXCOORD: glMultiTexCoord3f((DWORD)i[0],f[0],f[1],f[2]); break;
    case DL_NORMAL: glNormal3f(f[0],f[1],f[2]); break;
    case DL_ENABLE: glEnable((DWORD)i[0]); break;
    case DL_DISABLE: glDisable((DWORD)i[0]); break;
    case DL_MATRIXMODE: glMatrixMode((DWORD)i[0]); break;
    case DL_LOADIDENT: glLoadIdentity(); break;
    case DL_LOADMAT: glLoadMatrixf(f); break;
    case DL_MULTMAT: glMultMatrixf(f); break;
    case DL_PUSHMAT: glPushMatrix(); break;
    case DL_POPMAT: glPopMatrix(); break;
    case DL_ORTHO: glOrtho(f[0],f[1],f[2],f[3],f[4],f[5]); break;
    case DL_FRUSTUM: glFrustum(f[0],f[1],f[2],f[3],f[4],f[5]); break;
    case DL_TRANSLATE: glTranslatef(f[0],f[1],f[2]); break;
    case DL_SCALE: glScalef(f[0],f[1],f[2]); break;
    case DL_ROTATE: glRotatef(f[0],f[1],f[2],f[3]); break;
    case DL_DEPTHFUNC: glDepthFunc((DWORD)i[0]); break;
    case DL_BLENDFUNC: glBlendFunc((DWORD)i[0],(DWORD)i[1]); break;
    case DL_BLENDCOLOR: glBlendColor(f[0],f[1],f[2],f[3]); break;
    case DL_BLENDEQ: glBlendEquation((DWORD)i[0]); break;
    case DL_ALPHAFUNC: glAlphaFunc((DWORD)i[0],f[0]); break;
    case DL_LIGHTFV: glLightfv((DWORD)i[0],(DWORD)i[1],f); break;
    case DL_LIGHTMODELFV: glLightModelfv((DWORD)i[0],f); break;
    case DL_MATERIALFV: glMaterialfv((DWORD)i[0],(DWORD)i[1],f); break;
    case DL_COLORMAT: glColorMaterial((DWORD)i[0],(DWORD)i[1]); break;
    case DL_SCISSOR: glScissor(i[0],i[1],i[2],i[3]); break;
    case DL_STENCILFUNC: glStencilFunc((DWORD)i[0],i[1],(DWORD)i[2]); break;
    case DL_STENCILOP: glStencilOp((DWORD)i[0],(DWORD)i[1],(DWORD)i[2]); break;
    case DL_STENCILMASK: glStencilMask((DWORD)i[0]); break;
    case DL_CLEARSTENCIL: glClearStencil(i[0]); break;
    case DL_FOGF: glFogf((DWORD)i[0],f[0]); break;
    case DL_FOGFV: glFogfv((DWORD)i[0],f); break;
    case DL_CLEARDEPTH: glClearDepth(f[0]); break;
    case DL_DEPTHMASK: glDepthMask((BYTE)i[0]); break;
    case DL_COLORMASK: glColorMask((BYTE)i[0],(BYTE)i[1],(BYTE)i[2],(BYTE)i[3]); break;
    case DL_TEXPARAMI: glTexParameteri((DWORD)i[0],(DWORD)i[1],i[2]); break;
    case DL_BINDTEX: glBindTexture((DWORD)i[0],(DWORD)i[1]); break;
    case DL_DEPTHRANGE: glDepthRange(f[0],f[1]); break;
    case DL_CALL: glCallList((DWORD)i[0]); break;
    case DL_SHADEMODEL: glShadeModel((DWORD)i[0]); break;
    case DL_TEXENVI: glTexEnvi((DWORD)i[0],(DWORD)i[1],i[2]); break;
    case DL_TEXIMAGE: glTexImage2D((DWORD)i[0],i[1],(int)f[0],(int)f[1],
      (int)f[2],(int)f[3],(DWORD)i[2],(DWORD)i[3],d->data); break;
    case DL_TEXSUBIMAGE: glTexSubImage2D((DWORD)i[0],i[1],(int)f[0],
      (int)f[1],(int)f[2],(int)f[3],(DWORD)i[2],(DWORD)i[3],d->data); break;
    case DL_TEXIMAGE3D: glTexImage3D((DWORD)i[0],i[1],(int)f[0],(int)f[1],
      (int)f[2],(int)f[3],(int)f[4],(DWORD)i[2],(DWORD)i[3],d->data); break;
    case DL_TEXSUBIMAGE3D: glTexSubImage3D((DWORD)i[0],i[1],(int)f[0],
      (int)f[1],(int)f[2],(int)f[3],(int)f[4],(int)f[5],(DWORD)i[2],
      (DWORD)i[3],d->data); break;
    case DL_COMPRESSEDTEXIMAGE2D: glCompressedTexImage2D((DWORD)i[0],i[1],
      (DWORD)i[2],(int)f[0],(int)f[1],(int)f[2],i[3],d->data); break;
    case DL_COMPRESSEDTEXSUBIMAGE2D: glCompressedTexSubImage2D((DWORD)i[0],
      i[1],(int)f[0],(int)f[1],(int)f[2],(int)f[3],(DWORD)i[2],i[3],
      d->data); break;
    case DL_COPYTEXIMAGE: glCopyTexImage2D((DWORD)i[0],i[1],(DWORD)(int)f[0],
      (int)f[1],(int)f[2],(int)f[3],(int)f[4],(int)f[5]); break;
    case DL_COPYTEXSUBIMAGE: glCopyTexSubImage2D((DWORD)i[0],i[1],(int)f[0],
      (int)f[1],(int)f[2],(int)f[3],(int)f[4],(int)f[5]); break;
    case DL_COPYTEXSUBIMAGE3D: glCopyTexSubImage3D((DWORD)i[0],i[1],(int)f[0],
      (int)f[1],(int)f[2],(int)f[3],(int)f[4],(int)f[5],(int)f[6]); break;
    case DL_RASTERPOS: glRasterPos4f(f[0],f[1],f[2],f[3]); break;
    case DL_DRAWPIXELS: glDrawPixels(i[0],i[1],(DWORD)i[2],(DWORD)i[3],d->data); break;
    case DL_BITMAP: glBitmap(i[0],i[1],f[0],f[1],f[2],f[3],(const BYTE*)d->data); break;
    case DL_COPYPIXELS: glCopyPixels(i[0],i[1],i[2],i[3],(DWORD)(int)f[0]); break;
    case DL_PIXELZOOM: glPixelZoom(f[0],f[1]); break;
    case DL_PIXELSTORE: glPixelStorei((DWORD)i[0],i[1]); break;
    case DL_PIXELTRANSFERF: glPixelTransferf((DWORD)i[0],f[0]); break;
    case DL_PIXELTRANSFERI: glPixelTransferi((DWORD)i[0],i[1]); break;
    case DL_MAP1: glMap1f((DWORD)i[0],f[0],f[1],i[2],i[1],
      (const float*)d->data); break;
    case DL_MAP2: glMap2f((DWORD)i[0],f[0],f[1],i[3],i[1],f[2],f[3],
      i[3]*i[1],i[2],(const float*)d->data); break;
    case DL_MAPGRID1: glMapGrid1f(i[0],f[0],f[1]); break;
    case DL_MAPGRID2: glMapGrid2f(i[0],f[0],f[1],i[1],f[2],f[3]); break;
    case DL_EVALCOORD1: glEvalCoord1f(f[0]); break;
    case DL_EVALCOORD2: glEvalCoord2f(f[0],f[1]); break;
    case DL_EVALMESH1: glEvalMesh1((DWORD)i[0],i[1],i[2]); break;
    case DL_EVALMESH2: glEvalMesh2((DWORD)i[0],i[1],i[2],(int)f[0],(int)f[1]); break;
    case DL_EVALPOINT1: glEvalPoint1(i[0]); break;
    case DL_EVALPOINT2: glEvalPoint2(i[0],i[1]); break;
    case DL_INITNAMES: glInitNames(); break;
    case DL_LOADNAME: glLoadName((DWORD)i[0]); break;
    case DL_PUSHNAME: glPushName((DWORD)i[0]); break;
    case DL_POPNAME: glPopName(); break;
    case DL_PASSTHROUGH: glPassThrough(f[0]); break;
    case DL_POLYMODE: glPolygonMode((DWORD)i[0],(DWORD)i[1]); break;
    case DL_CULLFACE: glCullFace((DWORD)i[0]); break;
    case DL_FRONTFACE: glFrontFace((DWORD)i[0]); break;
    case DL_LINEWIDTH: glLineWidth(f[0]); break;
    case DL_POINTSIZE: glPointSize(f[0]); break;
    case DL_LINESTIPPLE: glLineStipple(i[0],(unsigned short)i[1]); break;
    case DL_POLYOFFSET: glPolygonOffset(f[0],f[1]); break;
    case DL_EDGEFLAG: glEdgeFlag((BYTE)i[0]); break;
    case DL_LOGICOP: glLogicOp((DWORD)i[0]); break;
    case DL_POLYSTIPPLE: glPolygonStipple((const BYTE*)d->data); break;
    case DL_RECT: glRectf(f[0],f[1],f[2],f[3]); break;
    case DL_INDEXMASK: glIndexMask((DWORD)i[0]); break;
    case DL_INDEX: glIndexf(f[0]); break;
    case DL_CLEARINDEX: glClearIndex(f[0]); break;
    case DL_TEXENVFV: glTexEnvfv((DWORD)i[0],(DWORD)i[1],f); break;
    case DL_TEXGENI: glTexGeni((DWORD)i[0],(DWORD)i[1],i[2]); break;
    case DL_TEXGENFV: glTexGenfv((DWORD)i[0],(DWORD)i[1],f); break;
    }
  }
  c->callDepth--; c->replaying--;
}
DWORD WINAPI glGenLists(int range){
  Ctx*c=g_cur; DWORD base; int i,j,free_n=0;
  if(!c||range<=0)return 0;
  for(i=0;i<256;i++)if(!c->lists[i].id)free_n++;
  if(range>free_n)return 0;
  for(base=1;;base++){ int ok=1;
    for(j=0;j<range;j++)if(dl_find(c,base+(DWORD)j)){ ok=0; break; }
    if(ok)break; }
  for(j=0;j<range;j++){ DList*L=dl_slot(c,base+(DWORD)j);
    if(L)L->defined=0; }
  return base;
}
void WINAPI glNewList(DWORD id,DWORD mode){
  Ctx*c=g_cur; DList*L;
  if(!c||!id||c->recId||c->replaying)return;
  L=dl_slot(c,id); if(!L)return;
  dl_free_cmds(L); L->defined=1;
  c->recId=id; c->recMode=(mode==0x1301)?0x1301:0x1300;
}
void WINAPI glEndList(void){ if(g_cur){ g_cur->recId=0; g_cur->recMode=0; } }
void WINAPI glDeleteLists(DWORD id,int range){
  Ctx*c=g_cur; int j;
  if(!c||range<=0)return;
  for(j=0;j<range;j++){ DList*L=dl_find(c,id+(DWORD)j);
    if(L&&c->recId!=id+(DWORD)j){ dl_free_cmds(L);
      L->id=0; L->defined=0; } }
}
int WINAPI glIsList(DWORD id){
  DList*L=g_cur?dl_find(g_cur,id):NULL;
  return (L&&L->defined)?1:0;
}
void WINAPI glListBase(DWORD base){ if(g_cur)g_cur->listBase=base; }
void WINAPI glCallList(DWORD id){
  Ctx*c=g_cur; DCmd*dc;
  if(!c||!id)return;
  dc=dl_rec(DL_CALL); if(dc)dc->i[0]=(int)id;
  if(dl_skip())return;
  dl_exec(c,id);
}
void WINAPI glCallLists(int n,DWORD type,const void*lists){
  Ctx*c=g_cur; int k; const BYTE*b=(const BYTE*)lists;
  if(!c||n<=0||!b)return;
  for(k=0;k<n;k++){ long off=0;
    switch(type){
    case 0x1400: off=(signed char)b[k]; break;
    case 0x1401: off=b[k]; break;
    case 0x1402: off=((const short*)b)[k]; break;
    case 0x1403: off=((const unsigned short*)b)[k]; break;
    case 0x1404: off=((const int*)b)[k]; break;
    case 0x1405: off=(long)((const unsigned*)b)[k]; break;
    case 0x1406: off=(long)((const float*)b)[k]; break;
    case 0x1407: off=(b[2*k]<<8)|b[2*k+1]; break;
    case 0x1408: off=(b[3*k]<<16)|(b[3*k+1]<<8)|b[3*k+2]; break;
    case 0x1409: off=(long)(((DWORD)b[4*k]<<24)|((DWORD)b[4*k+1]<<16)|
      ((DWORD)b[4*k+2]<<8)|b[4*k+3]); break;
    default: return;
    }
    glCallList(c->listBase+(DWORD)off);
  }
}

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
static int mat_inv(const float*m,float*o){
  float a[4][4],inv[4][4],det; int r,c,i,j;
  for(c=0;c<4;c++)for(r=0;r<4;r++)a[r][c]=m[c*4+r];
  for(r=0;r<4;r++)for(c=0;c<4;c++){
    float s[3][3]; int si=0,sj;
    for(i=0;i<4;i++){ if(i==r)continue; sj=0;
      for(j=0;j<4;j++){ if(j==c)continue; s[si][sj++]=a[i][j]; } si++; }
    inv[c][r]=(((r+c)&1)?-1.0f:1.0f)*
      (s[0][0]*(s[1][1]*s[2][2]-s[1][2]*s[2][1])
      -s[0][1]*(s[1][0]*s[2][2]-s[1][2]*s[2][0])
      +s[0][2]*(s[1][0]*s[2][1]-s[1][1]*s[2][0])); }
  det=a[0][0]*inv[0][0]+a[0][1]*inv[1][0]+a[0][2]*inv[2][0]+a[0][3]*inv[3][0];
  if(det==0)return 0;
  for(c=0;c<4;c++)for(r=0;r<4;r++)o[c*4+r]=inv[r][c]/det;
  return 1;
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
    c->gpuFull=0; c->w=nw;c->h=nh;c->fb=(DWORD*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh*4);
    c->zb=(float*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh*4);
    c->sb=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh);
    c->scx=0;c->scy=0;c->scw=nw;c->sch=nh;
    { int i; for(i=0;i<nw*nh;i++)c->zb[i]=1.0f; }
    c->vw=nw;c->vh=nh;c->vx=0;c->vy=0;
  }
}
HANDLE WINAPI wglCreateContext(HDC hdc){
  Ctx*c=(Ctx*)HeapAlloc(GetProcessHeap(),8,sizeof(Ctx));
  if(!c)return NULL; c->hdc=hdc; c->vr=c->vg=c->vb=1; c->va=1; c->ca=1; c->blendSrc=1; c->blendDst=0; c->blendSrcA=1; c->blendDstA=0; c->blendEq=0x8006;
  c->fogCoordSrc=0x8452; c->pointMax=64; c->pointAtt[0]=1; c->alphaFunc=0x0207; c->boundTex=-1; c->boundTex3d=-1; c->boundTexCube=-1;
  { int ui; for(ui=0;ui<3;ui++){ c->uboundTex[ui]=-1; c->uboundTex3d[ui]=-1;
      c->uboundTexCube[ui]=-1;
      c->utexEnvMode[ui]=0x2100; c->utexEnvColor[ui][3]=1; } } c->depthFunc=0x0201; c->depthMask=1; c->clearDepth=1; c->depthNear=0; c->depthFar=1;
  c->stencilFunc=0x0207; c->stencilMask=0xFF; c->stencilWriteMask=0xFF;
  c->stencilOpSFail=c->stencilOpDFail=c->stencilOpDPass=0x1E00;
  c->cmask[0]=c->cmask[1]=c->cmask[2]=c->cmask[3]=1;
  c->zoomX=1;c->zoomY=1;c->unpackAlign=4;c->packAlign=4;
  c->renderMode=0x1C00; c->fbType=0x0600; c->grid1n=1;c->grid1u2=1;c->grid2nu=1;c->grid2nv=1;
  c->grid2u2=1;c->grid2v2=1;
  c->trScale[0]=c->trScale[1]=c->trScale[2]=c->trScale[3]=1;
  c->trDepthScale=1;c->rpR=c->rpG=c->rpB=c->rpA=1;
  { int i; for(i=0;i<6;i++)c->mapSize[i]=256;
    for(i=0;i<256;i++){ c->mapR[i]=c->mapG[i]=c->mapB[i]=c->mapA[i]=i/255.0f;
      c->mapS[i]=(DWORD)i; c->mapI[i]=(DWORD)i; } }
  c->fogMode=0x0800; c->fogDensity=1; c->fogStart=0; c->fogEnd=1;
  { static DWORD fwNext; c->fwId=(fwNext++&0x7fff)<<16; }
  c->fogColor[0]=c->fogColor[1]=c->fogColor[2]=c->fogColor[3]=0;
  c->polyModeFront=c->polyModeBack=0x1B02; c->cullFaceMode=0x0405;
  c->frontFace=0x0901; c->lineWidth=1; c->pointSize=1;
  c->stippleFactor=1; c->stipplePattern=0xFFFF; c->logicOp=0x1503;
  c->shadeModel=0x1D01; c->edgeFlag=1; c->indexMask=0xFFFFFFFFu;
  c->texEnvMode=0x2100; c->texEnvColor[3]=1;
  { int u2,k2; for(u2=0;u2<4;u2++){ c->combRgb[u2]=0x2100;
      c->combAlpha[u2]=0x2100; c->combRgbScale[u2]=1;
      c->combAlphaScale[u2]=1;
      for(k2=0;k2<3;k2++){
        c->combSrcRgb[u2][k2]=k2==0?0x1702:(k2==1?0x8578:0x8576);
        c->combSrcAlpha[u2][k2]=c->combSrcRgb[u2][k2];
        c->combOpRgb[u2][k2]=0x0300; c->combOpAlpha[u2][k2]=0x0302; } } }
  c->sampleCoverage=1;
  { int gi; for(gi=0;gi<4;gi++)c->texGenMode[gi]=0x2400;
    c->texGenPlane[0][0]=1; c->texGenPlane[1][1]=1;
    c->texGenEyePlane[0][0]=1; c->texGenEyePlane[1][1]=1; }
  { int i; for(i=0;i<128;i++)c->polyStipple[i]=0xFF; }
  { int i,k; c->nz=1; c->lmAmb[0]=c->lmAmb[1]=c->lmAmb[2]=0.2f; c->lmAmb[3]=1;
    for(k=0;k<4;k++){ c->mAmb[k]=0.2f; c->mDif[k]=0.8f; c->mSpec[k]=0; c->mEmi[k]=0; }
    c->mAmb[3]=c->mDif[3]=c->mSpec[3]=c->mEmi[3]=1;
    for(i=0;i<8;i++){ Light*L=&c->lights[i];
      for(k=0;k<4;k++){ L->amb[k]=0; L->dif[k]=(i==0)?1:0; L->spec[k]=(i==0)?1:0; }
      L->amb[3]=L->dif[3]=L->spec[3]=1;
      L->pos[2]=1; L->spotDir[2]=-1; L->spotCut=180; L->attC=1; } }
  ctx_mat_init(c); ctx_size(c);
  return (HANDLE)c;
}
BOOL WINAPI wglMakeCurrent(HDC hdc,HANDLE ctx){
  if(g_cur&&g_cur!=(Ctx*)ctx)fw_submit(g_cur); /* 清單是共用的，換內容前先送出 */
  g_cur=(Ctx*)ctx; if(g_cur){ if(hdc)g_cur->hdc=hdc; ctx_size(g_cur); }
  return 1;
}
BOOL WINAPI wglDeleteContext(HANDLE ctx){
  Ctx*c=(Ctx*)ctx; if(!c)return 0;
  if(g_cur==c){ fw_submit(c); g_cur=NULL; }
  if(c->fb)HeapFree(GetProcessHeap(),0,c->fb);
  HeapFree(GetProcessHeap(),0,c); return 1;
}
HANDLE WINAPI wglGetCurrentContext(void){ return (HANDLE)g_cur; }
HDC WINAPI wglGetCurrentDC(void){ return g_cur?g_cur->hdc:NULL; }
BOOL WINAPI wglShareLists(HANDLE a,HANDLE b){ (void)a;(void)b; return 1; }
BOOL WINAPI wglCopyContext(HANDLE a,HANDLE b,DWORD m){ (void)a;(void)b;(void)m; return 1; }
void* WINAPI wglGetProcAddress(const char* name){
  HANDLE m=GetModuleHandleA("opengl32.dll"); void* p; char buf[96]; int n,i;
  if(!m||!name)return NULL;
  p=GetProcAddress(m,name); if(p)return p;
  /* r747: ARB/EXT alias names (glGenBuffersARB etc.) resolve to the core
   * export; extension string advertises them, so NULL here broke games
   * using the ARB entry points. */
  n=0; while(name[n]&&n<92){buf[n]=name[n];n++;} buf[n]=0;
  if(n>3&&((buf[n-3]=='A'&&buf[n-2]=='R'&&buf[n-1]=='B')||
           (buf[n-3]=='E'&&buf[n-2]=='X'&&buf[n-1]=='T'))){
    buf[n-3]=0; p=GetProcAddress(m,buf);
    if(p){ volatile DWORD*q=(volatile DWORD*)0x00f01000;
      if(q[0]!=0x31545357){q[0]=0x31545357;q[1]=1;} q[89]++; return p; }
  }
  (void)i; return NULL;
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
/* r744 shim stats page (see ddraw dg_stats_mirror): draw counters at
 * DWORDs [32..], direct increments, zero behavior change. */
static volatile DWORD* gl_wst(void){ volatile DWORD*p=(volatile DWORD*)0x00f01000;
  if(p[0]!=0x31545357){ p[0]=0x31545357; p[1]=1; } return p; }
BOOL WINAPI wglSwapBuffers(HDC hdc){
  Ctx*c=g_cur; BYTE bmi[40]; int i;
  if(!c){ return 0; }
  if(hdc)c->hdc=hdc; ctx_size(c);
  if(!c->fb||!c->hdc)return 0;
  if(fw_present(c)){ volatile DWORD*p=gl_wst(); p[32]++; p[39]+=(DWORD)(c->w*c->h); return 1; }
  fw_sync(c);
  z(bmi,40); *(DWORD*)(bmi+0)=40; *(LONG*)(bmi+4)=c->w; *(LONG*)(bmi+8)=-c->h;
  *(short*)(bmi+12)=1; *(short*)(bmi+14)=32;
  { volatile DWORD*p=gl_wst(); p[32]++; p[39]+=(DWORD)(c->w*c->h); } /* r744 */
  i=StretchDIBits(c->hdc,0,0,c->w,c->h,0,0,c->w,c->h,c->fb,bmi,0,0x00CC0020);
  return i!=0;
}
BOOL WINAPI SwapBuffers(HDC hdc){ return wglSwapBuffers(hdc); }

/* ---- selection / feedback (GL 1.1) ----
   RENDER 1C00 / FEEDBACK 1C01 / SELECT 1C02. Selection: primitives
   clipped against the NDC cube mark a pending hit (min/max depth);
   a hit record (name count, minZ, maxZ as 0..2^32-1, names) is
   flushed when the name stack changes or selection mode exits.
   Feedback: clipped primitives are written as tokens + window-coord
   vertices in the GL_2D/3D/3D_COLOR/3D_COLOR_TEXTURE/
   4D_COLOR_TEXTURE formats (tex r=0,q=1; only s/t are tracked).
   Framebuffer writes (plot/clear) are suppressed outside RENDER. */
static float dep_of(Ctx*c,float zndc){
  float d=c->depthNear+(c->depthFar-c->depthNear)*(zndc+1)*0.5f;
  return d<0?0:(d>1?1:d); }
static void sel_flush(Ctx*c){
  int i,need;
  if(!c->hitPending)return;
  c->hitPending=0;
  need=3+c->nameDepth;
  if(c->selBuf&&c->selPos+need<=c->selSize){
    c->selBuf[c->selPos++]=(DWORD)c->nameDepth;
    c->selBuf[c->selPos++]=(DWORD)(c->hitMinZ*4294967295.0);
    c->selBuf[c->selPos++]=(DWORD)(c->hitMaxZ*4294967295.0);
    for(i=0;i<c->nameDepth;i++)c->selBuf[c->selPos++]=c->nameStack[i];
  } else c->selOverflow=1;
  c->selHits++;
}
static void sel_hit(Ctx*c,float dep){
  if(!c->hitPending){ c->hitPending=1; c->hitMinZ=dep; c->hitMaxZ=dep; }
  else { if(dep<c->hitMinZ)c->hitMinZ=dep;
         if(dep>c->hitMaxZ)c->hitMaxZ=dep; } }
static void fb_put(Ctx*c,float v){
  if(c->fbBuf&&c->fbPos<c->fbSize)c->fbBuf[c->fbPos]=v;
  else c->fbOverflow=1;
  c->fbPos++; }
static void fb_vert(Ctx*c,Vert*v){
  float x=c->vx+(v->x+1)*0.5f*c->vw;
  float y=c->vy+(v->y+1)*0.5f*c->vh;
  float d=dep_of(c,v->z);
  fb_put(c,x); fb_put(c,y);
  if(c->fbType==0x0600)return;
  fb_put(c,d);
  if(c->fbType==0x0601)return;
  if(c->fbType==0x0604)fb_put(c,v->cw);
  fb_put(c,v->r); fb_put(c,v->g); fb_put(c,v->b); fb_put(c,v->a);
  if(c->fbType==0x0603||c->fbType==0x0604){
    fb_put(c,v->s); fb_put(c,v->t); fb_put(c,0); fb_put(c,1); } }
static void fb_raster(Ctx*c,DWORD token){
  Vert v; z(&v,sizeof(v));
  v.x=c->vw?(c->rpX-c->vx)*2.0f/c->vw-1:0;
  v.y=c->vh?(c->rpY-c->vy)*2.0f/c->vh-1:0;
  { float den=c->depthFar-c->depthNear;
    v.z=den!=0?((c->rpZ-c->depthNear)/den)*2-1:0; }
  v.cw=c->rpW!=0?1.0f/c->rpW:1;
  v.r=c->rpR; v.g=c->rpG; v.b=c->rpB; v.a=c->rpA;
  fb_put(c,(float)(int)token); fb_vert(c,&v); }
static float clip_dist(Vert*v,int plane){
  switch(plane){
    case 0: return v->x+1; case 1: return 1-v->x;
    case 2: return v->y+1; case 3: return 1-v->y;
    case 4: return v->z+1; default: return 1-v->z; } }
static void vert_lerp(Vert*o,Vert*a,Vert*b,float t){
  o->x=a->x+(b->x-a->x)*t; o->y=a->y+(b->y-a->y)*t;
  o->z=a->z+(b->z-a->z)*t; o->r=a->r+(b->r-a->r)*t;
  o->g=a->g+(b->g-a->g)*t; o->b=a->b+(b->b-a->b)*t;
  o->a=a->a+(b->a-a->a)*t; o->s=a->s+(b->s-a->s)*t;
  o->t=a->t+(b->t-a->t)*t; o->fog=a->fog+(b->fog-a->fog)*t;
  o->sr=a->sr+(b->sr-a->sr)*t; o->sg=a->sg+(b->sg-a->sg)*t;
  o->sb=a->sb+(b->sb-a->sb)*t;
  o->cw=a->cw+(b->cw-a->cw)*t; }
static int clip_poly(Vert*in,int n,Vert*out){
  Vert*cur=in,*nxt=out,*tmp; int plane,i,m;
  for(plane=0;plane<6&&n>0;plane++){
    m=0;
    for(i=0;i<n;i++){
      Vert*a=&cur[i],*b=&cur[(i+1)%n];
      float da=clip_dist(a,plane),db=clip_dist(b,plane);
      if(da>=0)nxt[m++]=*a;
      if((da>=0)!=(db>=0)){
        float t=da/(da-db);
        vert_lerp(&nxt[m],a,b,t); m++; } }
    tmp=cur; cur=nxt; nxt=tmp; n=m; }
  if(cur!=out)for(i=0;i<n;i++)out[i]=cur[i];
  return n; }
static void sel_fb_poly(Ctx*c,Vert**vs,int n){
  Vert*buf; int i,m,cap=n+16;
  buf=(Vert*)HeapAlloc(GetProcessHeap(),0,(DWORD)cap*2*sizeof(Vert));
  if(!buf)return;
  for(i=0;i<n;i++)buf[i]=*vs[i];
  m=clip_poly(buf,n,buf+cap);
  if(m>0){
    if(c->renderMode==0x1C02){
      for(i=0;i<m;i++)sel_hit(c,dep_of(c,buf[cap+i].z)); }
    else if(c->renderMode==0x1C01){
      fb_put(c,(float)0x0703); fb_put(c,(float)m);
      for(i=0;i<m;i++)fb_vert(c,&buf[cap+i]); } }
  HeapFree(GetProcessHeap(),0,buf); }
static void sel_fb_line(Ctx*c,Vert*a,Vert*b,int reset){
  float t0=0,t1=1; int plane; Vert va,vb;
  for(plane=0;plane<6;plane++){
    float da=clip_dist(a,plane),db=clip_dist(b,plane);
    if(da<0&&db<0)return;
    if(da<0){ float t=da/(da-db); if(t>t0)t0=t; }
    if(db<0){ float t=da/(da-db); if(t<t1)t1=t; }
    if(t0>t1)return; }
  vert_lerp(&va,a,b,t0); vert_lerp(&vb,a,b,t1);
  if(c->renderMode==0x1C02){
    sel_hit(c,dep_of(c,va.z)); sel_hit(c,dep_of(c,vb.z)); }
  else if(c->renderMode==0x1C01){
    fb_put(c,(float)(reset?0x0707:0x0702));
    fb_vert(c,&va); fb_vert(c,&vb); } }
static void sel_fb_point(Ctx*c,Vert*v){
  int plane;
  for(plane=0;plane<6;plane++)if(clip_dist(v,plane)<0)return;
  if(c->renderMode==0x1C02)sel_hit(c,dep_of(c,v->z));
  else if(c->renderMode==0x1C01){
    fb_put(c,(float)0x0701); fb_vert(c,v); } }
static void sel_fb_end(Ctx*c){
  int i; static Vert*vs[8192]; /* static: 32KB stack array needs chkstk */
  for(i=0;i<c->nv;i++)vs[i]=&c->verts[i];
  switch(c->mode){
    case 0: for(i=0;i<c->nv;i++)sel_fb_point(c,vs[i]); break;
    case 1: for(i=0;i+1<c->nv;i+=2)sel_fb_line(c,vs[i],vs[i+1],0); break;
    case 2: for(i=0;i<c->nv;i++)
      sel_fb_line(c,vs[i],vs[(i+1)%c->nv],i>0); break;
    case 3: for(i=0;i+1<c->nv;i++)
      sel_fb_line(c,vs[i],vs[i+1],i>0); break;
    case 4: for(i=0;i+2<c->nv;i+=3)sel_fb_poly(c,vs+i,3); break;
    case 5: for(i=0;i+2<c->nv;i++)sel_fb_poly(c,vs+i,3); break;
    case 6: for(i=1;i+1<c->nv;i++){
      Vert*t[3]; t[0]=vs[0]; t[1]=vs[i]; t[2]=vs[i+1];
      sel_fb_poly(c,t,3); } break;
    case 7: for(i=0;i+3<c->nv;i+=4)sel_fb_poly(c,vs+i,4); break;
    case 8: for(i=0;i+3<c->nv;i+=2)sel_fb_poly(c,vs+i,4); break;
    case 9: if(c->nv>=3)sel_fb_poly(c,vs,c->nv); break;
    default: break; } }
void WINAPI glSelectBuffer(int size,DWORD*buf){
  Ctx*c=g_cur; if(!c)return;
  if(dl_recording(c)&&c->recMode==0x1300)return;
  c->selBuf=buf; c->selSize=size<0?0:size; }
void WINAPI glFeedbackBuffer(int size,DWORD type,float*buf){
  Ctx*c=g_cur; if(!c)return;
  if(dl_recording(c)&&c->recMode==0x1300)return;
  c->fbBuf=buf; c->fbSize=size<0?0:size; c->fbType=(int)type; }
int WINAPI glRenderMode(DWORD mode){
  Ctx*c=g_cur; int ret=0;
  if(!c||mode<0x1C00||mode>0x1C02)return 0;
  if(dl_recording(c)&&c->recMode==0x1300)return 0;
  if(c->renderMode==0x1C02){ sel_flush(c);
    ret=c->selOverflow?-1:c->selHits; }
  else if(c->renderMode==0x1C01)
    ret=c->fbOverflow?-c->fbPos:c->fbPos;
  c->renderMode=(int)mode;
  if(mode==0x1C02){ c->selPos=0; c->selHits=0;
    c->selOverflow=0; c->hitPending=0; }
  if(mode==0x1C01){ c->fbPos=0; c->fbOverflow=0; }
  return ret; }
void WINAPI glInitNames(void){
  DCmd*dc=dl_rec(DL_INITNAMES); (void)dc;
  if(dl_skip()||!g_cur)return;
  if(g_cur->renderMode==0x1C02)sel_flush(g_cur);
  g_cur->nameDepth=0; }
void WINAPI glLoadName(DWORD name){
  DCmd*dc=dl_rec(DL_LOADNAME); if(dc)dc->i[0]=(int)name;
  if(dl_skip()||!g_cur)return;
  if(g_cur->renderMode==0x1C02)sel_flush(g_cur);
  if(g_cur->nameDepth==0)g_cur->nameDepth=1;
  g_cur->nameStack[g_cur->nameDepth-1]=name; }
void WINAPI glPushName(DWORD name){
  DCmd*dc=dl_rec(DL_PUSHNAME); if(dc)dc->i[0]=(int)name;
  if(dl_skip()||!g_cur)return;
  if(g_cur->renderMode==0x1C02)sel_flush(g_cur);
  if(g_cur->nameDepth<64)
    g_cur->nameStack[g_cur->nameDepth++]=name; }
void WINAPI glPopName(void){
  DCmd*dc=dl_rec(DL_POPNAME); (void)dc;
  if(dl_skip()||!g_cur)return;
  if(g_cur->renderMode==0x1C02)sel_flush(g_cur);
  if(g_cur->nameDepth>0)g_cur->nameDepth--; }
void WINAPI glPassThrough(float token){
  DCmd*dc=dl_rec(DL_PASSTHROUGH); if(dc)dc->f[0]=token;
  if(dl_skip()||!g_cur)return;
  if(g_cur->renderMode==0x1C01){
    fb_put(g_cur,(float)0x0700); fb_put(g_cur,token); } }
void WINAPI glGetPointerv(DWORD n,void**p){
  if(!p)return; *p=NULL;
  if(!g_cur)return;
  if(n==0x0DF3)*p=(void*)g_cur->selBuf;
  else if(n==0x0DF0)*p=(void*)g_cur->fbBuf; }
void WINAPI glClearColor(float r,float g,float b,float a){
  DCmd*dc=dl_rec(DL_CLEARCOLOR);
  if(dc){dc->f[0]=r;dc->f[1]=g;dc->f[2]=b;dc->f[3]=a;}
  if(dl_skip())return;
  if(!g_cur)return; g_cur->cr=r;g_cur->cg=g;g_cur->cb=b;g_cur->ca=a;
}
void WINAPI glClear(DWORD mask){ gl_wst()[38]++; /* r744 */
  Ctx*c=g_cur; int i,n; DWORD px; DCmd*dc=dl_rec(DL_CLEAR);
  if(dc)dc->i[0]=(int)mask; if(dl_skip())return;
  if(!c||c->renderMode!=0x1C00||!c->fb)return; ctx_size(c);
  if(fw_clear(c,mask))return;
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
  DCmd*dc=dl_rec(DL_VIEWPORT);
  if(dc){dc->i[0]=x;dc->i[1]=y;dc->i[2]=w;dc->i[3]=h;}
  if(dl_skip())return;
  if(!g_cur)return; g_cur->vx=x;g_cur->vy=y;g_cur->vw=w;g_cur->vh=h;
}
void WINAPI glColor3f(float r,float g,float b){ DCmd*dc=dl_rec(DL_COLOR); if(dc){dc->f[0]=r;dc->f[1]=g;dc->f[2]=b;dc->f[3]=1;} if(dl_skip())return; if(g_cur){g_cur->vr=r;g_cur->vg=g;g_cur->vb=b;g_cur->va=1;} }
void WINAPI glColor4f(float r,float g,float b,float a){ DCmd*dc=dl_rec(DL_COLOR); if(dc){dc->f[0]=r;dc->f[1]=g;dc->f[2]=b;dc->f[3]=a;} if(dl_skip())return; if(g_cur){g_cur->vr=r;g_cur->vg=g;g_cur->vb=b;g_cur->va=a;} }
void WINAPI glColor3ub(BYTE r,BYTE g,BYTE b){ glColor3f(r/255.0f,g/255.0f,b/255.0f); }
void WINAPI glColor4ub(BYTE r,BYTE g,BYTE b,BYTE a){ glColor4f(r/255.0f,g/255.0f,b/255.0f,a/255.0f); }
void WINAPI glBegin(DWORD mode){ gl_wst()[33]++; /* r744 */ if(g_cur&&g_cur->inEval){ g_cur->mode=(int)mode; g_cur->nv=0; return; } DCmd*dc=dl_rec(DL_BEGIN); if(dc)dc->i[0]=(int)mode; if(dl_skip())return; if(g_cur){g_cur->mode=(int)mode;g_cur->nv=0;g_cur->stipplePos=0; g_fastP=0; if(!dl_recording(g_cur))fw_begin(g_cur,(int)mode);} }
static float edge(float ax,float ay,float bx,float by,float px,float py){
  return (px-ax)*(by-ay)-(py-ay)*(bx-ax);
}
static float blend_factor(Ctx*c,int f,int chan,float sr,float sg,float sb,float sa,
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
    case 0x8001: return c->blendColor[chan];
    case 0x8002: return 1-c->blendColor[chan];
    case 0x8003: return c->blendColor[3];
    case 0x8004: return 1-c->blendColor[3];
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
  if(c->renderMode!=0x1C00)return;
  if(x<0||y<0||x>=c->w||y>=c->h)return;
  fw_soft_write(c);
  if(c->scissorTest){ int gy=c->h-1-y;
    if(x<c->scx||x>=c->scx+c->scw||gy<c->scy||gy>=c->scy+c->sch)return; }
  if(c->polyStippleOn&&c->inPolyFill){ int gy=c->h-1-y;
    BYTE bits=c->polyStipple[(gy&31)*4+((x&31)>>3)];
    int bit=c->unpackLsb?((bits>>(x&7))&1):((bits>>(7-(x&7)))&1);
    if(!bit)return; }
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
  if(c->activeQuery)c->querySamples++; /* SAMPLES_PASSED */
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
  { DWORD d=c->fb[idx]; DWORD sp; DWORD m=0;
    if(c->blend){
      float dr=((d>>16)&255)/255.0f, dg=((d>>8)&255)/255.0f;
      float db=(d&255)/255.0f, da=((d>>24)&255)/255.0f;
      float o[4]; int k; float s[4];
      s[0]=r;s[1]=g;s[2]=b;s[3]=a;
      for(k=0;k<4;k++){ float dv=(k==0?dr:(k==1?dg:(k==2?db:da)));
        float sv=s[k]*blend_factor(c,k==3?c->blendSrcA:c->blendSrc,k,r,g,b,a,dr,dg,db,da);
        float dw=dv*blend_factor(c,k==3?c->blendDstA:c->blendDst,k,r,g,b,a,dr,dg,db,da);
        if(c->blendEq==0x8007)o[k]=s[k]<dv?s[k]:dv;
        else if(c->blendEq==0x8008)o[k]=s[k]>dv?s[k]:dv;
        else if(c->blendEq==0x800A)o[k]=sv-dw;
        else if(c->blendEq==0x800B)o[k]=dw-sv;
        else o[k]=sv+dw; }
      sp=pack4(o[0],o[1],o[2],o[3]);
    } else sp=pack4(r,g,b,a);
    if(c->logicOpOn){
      switch(c->logicOp){
        case 0x1500: sp=0; break;
        case 0x1501: sp=sp&d; break;
        case 0x1502: sp=sp&~d; break;
        case 0x1504: sp=~sp&d; break;
        case 0x1505: sp=d; break;
        case 0x1506: sp=sp^d; break;
        case 0x1507: sp=sp|d; break;
        case 0x1508: sp=~(sp|d); break;
        case 0x1509: sp=~(sp^d); break;
        case 0x150A: sp=~d; break;
        case 0x150B: sp=sp|~d; break;
        case 0x150C: sp=~sp; break;
        case 0x150D: sp=~sp|d; break;
        case 0x150E: sp=~(sp&d); break;
        case 0x150F: sp=0xFFFFFFFFu; break;
        default: break; /* COPY */
      }
    }
    if(c->cmask[0])m|=0x00FF0000u; if(c->cmask[1])m|=0x0000FF00u;
    if(c->cmask[2])m|=0x000000FFu; if(c->cmask[3])m|=0xFF000000u;
    c->fb[idx]=(d&~m)|(sp&m);
  }
}
static float wrapf(float v,int mode){
  int i; float f;
  if(mode==0x2901){ i=(int)v; if(v<0)i--; return v-(float)i; }
  if(mode==0x8370){ i=(int)v; if(v<0)i--; f=v-(float)i;
    return (i&1)?1-f:f; }
  /* CLAMP 0x2900 / CLAMP_TO_EDGE 0x812F / CLAMP_TO_BORDER 0x812D:
     clamp coordinate; linear fetch clamps texel indices, giving
     edge texels (border-color blending not modeled). */
  return v<0?0:(v>1?1:v);
}
static int clampi(int v,int n){ return v<0?0:(v>=n?n-1:v); }
static DWORD tex_norm_target(DWORD target){
  if(target>=0x8515&&target<=0x851A)return 0x8513;
  if(target==0x806F||target==0x8513)return target;
  return 0x0DE1; }
static int* unit_slot(Ctx*c,int unit,DWORD target){
  target=tex_norm_target(target);
  if(unit<=0)return target==0x806F?&c->boundTex3d
    :(target==0x8513?&c->boundTexCube:&c->boundTex);
  if(unit>3)unit=3;
  return target==0x806F?&c->uboundTex3d[unit-1]
    :(target==0x8513?&c->uboundTexCube[unit-1]
      :&c->uboundTex[unit-1]); }
static int unit_tex3d(Ctx*c,int unit){
  return unit<=0?c->tex3d:c->utex3d[unit-1]; }
static int unit_texcube(Ctx*c,int unit){
  return unit<=0?c->texCube:c->utexCube[unit-1]; }
static int tex_active_u(Ctx*c,int unit){
  if(unit_tex3d(c,unit))return *unit_slot(c,unit,0x806F)>=0;
  if(unit_texcube(c,unit))return *unit_slot(c,unit,0x8513)>=0;
  return (unit<=0?c->tex2d:c->utex2d[unit-1])
    &&*unit_slot(c,unit,0x0DE1)>=0; }
/* cube face select from direction (s,t,r)=(x,y,z); returns face
   0..5 and face uv. Seam filtering across faces not modeled. */
static int cube_face_uv(float x,float y,float z,float*uu,float*vv){
  float ax=x<0?-x:x, ay=y<0?-y:y, az=z<0?-z:z, sc,tc,ma; int face;
  if(ax>=ay&&ax>=az){ if(x>=0){face=0;sc=-z;tc=-y;ma=ax;}
    else {face=1;sc=z;tc=-y;ma=ax;} }
  else if(ay>=az){ if(y>=0){face=2;sc=x;tc=z;ma=ay;}
    else {face=3;sc=x;tc=-z;ma=ay;} }
  else { if(z>=0){face=4;sc=x;tc=-y;ma=az;}
    else {face=5;sc=-x;tc=-y;ma=az;} }
  if(ma==0){ *uu=0.5f; *vv=0.5f; return face; }
  *uu=0.5f*(sc/ma+1); *vv=0.5f*(tc/ma+1); return face; }
static int depth_int_fmt(int f){
  return f==0x1902||f==0x81A5||f==0x81A6||f==0x81A7; }
static void tex_depth_apply(Tex*tx,float r,float*out){
  float d=out[0]; /* depth in R */
  if(!depth_int_fmt(tx->intFmt))return;
  if(tx->cmpMode==0x884E){ /* COMPARE_R_TO_TEXTURE */
    int pass;
    switch(tx->cmpFunc){
      case 0x0200: pass=0; break;
      case 0x0202: pass=(r==d); break;
      case 0x0203: pass=(r<=d); break;
      case 0x0204: pass=(r>d); break;
      case 0x0205: pass=(r!=d); break;
      case 0x0206: pass=(r>=d); break;
      case 0x0207: pass=1; break;
      default: pass=(r<d); break; } /* LEQUAL default func is
         0x0203; unset (0) treated as LESS-ish via default */
    out[0]=out[1]=out[2]=pass?1.0f:0.0f; out[3]=1; return; }
  /* DEPTH_TEXTURE_MODE: LUMINANCE default, INTENSITY, ALPHA */
  if(tx->depthMode==0x1906){ out[0]=out[1]=out[2]=1; out[3]=d; }
  else if(tx->depthMode==0x8049){ out[0]=out[1]=out[2]=d; out[3]=d; }
  else { out[0]=out[1]=out[2]=d; out[3]=1; } }

/* ---- GL 1.4 mipmaps: level storage, GENERATE_MIPMAP box filter,
   BASE/MAX_LEVEL + MIN/MAX_LOD, min-filter level selection from the
   triangle uv footprint (triRho). 2D only; cube/3D keep level 0.
   Incomplete mip chain falls back to level 0 instead of black. ---- */
static void tex_free_mips(Tex*tx){ int i;
  for(i=0;i<12;i++){ if(tx->mip[i])HeapFree(GetProcessHeap(),0,tx->mip[i]);
    tx->mip[i]=NULL; tx->mipW[i]=tx->mipH[i]=0; } }
static void tex_gen_mips(Tex*tx){
  int lw,lh,lv; const BYTE*src;
  tex_free_mips(tx);
  if(!tx->rgba||tx->w<=0||tx->h<=0||tx->d>1)return;
  lw=tx->w; lh=tx->h; src=tx->rgba;
  for(lv=0;lv<12&&(lw>1||lh>1);lv++){
    int nw=lw>1?lw/2:1, nh=lh>1?lh/2:1, x,y,k;
    BYTE*dst=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)nw*nh*4);
    if(!dst)return;
    for(y=0;y<nh;y++)for(x=0;x<nw;x++){
      int sx=x*2, sy=y*2, sx1=sx+1<lw?sx+1:lw-1, sy1=sy+1<lh?sy+1:lh-1;
      for(k=0;k<4;k++)
        dst[(y*nw+x)*4+k]=(BYTE)((src[(sy*lw+sx)*4+k]
          +src[(sy*lw+sx1)*4+k]+src[(sy1*lw+sx)*4+k]
          +src[(sy1*lw+sx1)*4+k]+2)/4); }
    tx->mip[lv]=dst; tx->mipW[lv]=nw; tx->mipH[lv]=nh;
    src=dst; lw=nw; lh=nh; } }
static int tex_max_level_avail(Tex*tx){ int i,m=0;
  for(i=0;i<12;i++)if(tx->mip[i])m=i+1; return m; }
static float flog2_(float v){ int e=0; float f=v;
  if(v<=0)return -16.0f;
  while(f>=2.0f){ f*=0.5f; e++; } while(f<1.0f){ f*=2.0f; e--; }
  return (float)e+(f-1.0f)*1.442695f/(1.0f+(f-1.0f)*0.442695f); }
static void tex_fetch_level(Tex*tx,int level,float u,float v,float w,
                            int linear,float*out){
  const BYTE*img; int iw,ih,d,k;
  if(level<=0||level>12||!tx->mip[level-1]){
    img=tx->rgba; iw=tx->w; ih=tx->h; d=tx->d>0?tx->d:1; }
  else { img=tx->mip[level-1]; iw=tx->mipW[level-1];
    ih=tx->mipH[level-1]; d=1; }
  if(linear){
    float fx=u*iw-0.5f, fy=v*ih-0.5f, fz=w*d-0.5f;
    int x0=(int)fx, y0=(int)fy, z0=(int)fz, dz; float ax,ay,az;
    if(fx<0)x0--; if(fy<0)y0--; if(fz<0)z0--;
    ax=fx-x0; ay=fy-y0; az=fz-z0;
    for(k=0;k<4;k++){ float acc=0;
      for(dz=0;dz<2;dz++){ int zi=clampi(z0+dz,d);
        float wz=dz?az:1-az; float p00,p10,p01,p11; int xi,yi;
        const BYTE*sl=&img[zi*iw*ih*4];
        xi=clampi(x0,iw); yi=clampi(y0,ih);
        p00=sl[(yi*iw+xi)*4+k]/255.0f;
        xi=clampi(x0+1,iw); p10=sl[(yi*iw+xi)*4+k]/255.0f;
        xi=clampi(x0,iw); yi=clampi(y0+1,ih);
        p01=sl[(yi*iw+xi)*4+k]/255.0f;
        xi=clampi(x0+1,iw); p11=sl[(yi*iw+xi)*4+k]/255.0f;
        acc+=wz*((p00*(1-ax)+p10*ax)*(1-ay)+(p01*(1-ax)+p11*ax)*ay); }
      out[k]=acc; }
  } else {
    int xi=clampi((int)(u*iw),iw), yi=clampi((int)(v*ih),ih);
    int zi=clampi((int)(w*d),d);
    const BYTE*p=&img[((zi*ih+yi)*iw+xi)*4];
    out[0]=p[0]/255.0f; out[1]=p[1]/255.0f;
    out[2]=p[2]/255.0f; out[3]=p[3]/255.0f; } }
static void tex_sample_u(Ctx*c,int unit,float s,float t,float r,float*out){
  Tex*tx; float u,v,w; int d; int slot;
  out[0]=out[1]=out[2]=out[3]=1;
  if(!unit_tex3d(c,unit)&&unit_texcube(c,unit)){
    float uu,vv; int face,k; BYTE*sl;
    slot=*unit_slot(c,unit,0x8513); if(slot<0)return;
    tx=&c->texs[slot];
    if(!tx->rgba||tx->w<=0||tx->h<=0||tx->d<6)return;
    face=cube_face_uv(s,t,r,&uu,&vv);
    uu=wrapf(uu,tx->wrapS); vv=wrapf(vv,tx->wrapT);
    sl=&tx->rgba[face*tx->w*tx->h*4];
    if(tx->magF==0x2601){
      float fx=uu*tx->w-0.5f, fy=vv*tx->h-0.5f, ax2,ay2;
      int x0=(int)fx, y0=(int)fy;
      if(fx<0)x0--; if(fy<0)y0--; ax2=fx-x0; ay2=fy-y0;
      for(k=0;k<4;k++){
        float p00=sl[(clampi(y0,tx->h)*tx->w+clampi(x0,tx->w))*4+k];
        float p10=sl[(clampi(y0,tx->h)*tx->w+clampi(x0+1,tx->w))*4+k];
        float p01=sl[(clampi(y0+1,tx->h)*tx->w+clampi(x0,tx->w))*4+k];
        float p11=sl[(clampi(y0+1,tx->h)*tx->w+clampi(x0+1,tx->w))*4+k];
        out[k]=((p00*(1-ax2)+p10*ax2)*(1-ay2)
              +(p01*(1-ax2)+p11*ax2)*ay2)/255.0f; }
    } else {
      int xi=clampi((int)(uu*tx->w),tx->w);
      int yi=clampi((int)(vv*tx->h),tx->h);
      BYTE*p=&sl[(yi*tx->w+xi)*4];
      out[0]=p[0]/255.0f; out[1]=p[1]/255.0f;
      out[2]=p[2]/255.0f; out[3]=p[3]/255.0f; }
    tex_depth_apply(tx,r,out); return; }
  if(unit_tex3d(c,unit)){ slot=*unit_slot(c,unit,0x806F);
    if(slot<0)return; tx=&c->texs[slot]; }
  else { slot=*unit_slot(c,unit,0x0DE1);
    if(!(unit<=0?c->tex2d:c->utex2d[unit-1])||slot<0)return;
    tx=&c->texs[slot]; }
  if(!tx->rgba||tx->w<=0||tx->h<=0)return;
  (void)d;
  u=wrapf(s,tx->wrapS); v=wrapf(t,tx->wrapT); w=wrapf(r,tx->wrapR);
  { int mf=tx->minF, isMip=(mf>=0x2700&&mf<=0x2703);
    float lod=flog2_(c->triRho[unit]*(float)(tx->w>tx->h?tx->w:tx->h))
              +c->lodBias[unit];
    if(isMip&&lod>0&&(tx->mip[0]||tx->baseLevel>0)){
      int avail=tex_max_level_avail(tx);
      float lf=lod;
      if(lf<tx->minLod)lf=tx->minLod; if(lf>tx->maxLod)lf=tx->maxLod;
      lf+=(float)tx->baseLevel;
      if(lf<(float)tx->baseLevel)lf=(float)tx->baseLevel;
      if(lf>(float)tx->maxLevel)lf=(float)tx->maxLevel;
      if(lf>(float)avail)lf=(float)avail;
      if(lf<0)lf=0;
      if(mf==0x2702||mf==0x2703){ /* *_MIPMAP_LINEAR: blend levels */
        int l0=(int)lf; float fr=lf-(float)l0, hi[4]; int k;
        tex_fetch_level(tx,l0,u,v,w,mf==0x2703,out);
        if(fr>0&&l0<avail){ tex_fetch_level(tx,l0+1,u,v,w,mf==0x2703,hi);
          for(k=0;k<4;k++)out[k]=out[k]*(1-fr)+hi[k]*fr; } }
      else { int lv=(int)(lf+0.5f);
        tex_fetch_level(tx,lv,u,v,w,mf==0x2701,out); }
    } else if(lod>0&&!isMip){
      tex_fetch_level(tx,tx->baseLevel,u,v,w,mf==0x2601,out); }
    else tex_fetch_level(tx,tx->baseLevel,u,v,w,tx->magF==0x2601,out); }
  tex_depth_apply(tx,r,out);
}
static void line(Ctx*c,Vert*a,Vert*b);
static void point_stamp(Ctx*c,Vert*v){
  int cx=(int)(c->vx+(v->x+1)*0.5f*c->vw);
  int cy=(int)(c->h-(c->vy+(v->y+1)*0.5f*c->vh));
  float dsz=c->pointSize; int sz; int lo,hi,xx,yy;
  { float dd=v->fog<0?-v->fog:v->fog;
    float den=c->pointAtt[0]+c->pointAtt[1]*dd+c->pointAtt[2]*dd*dd;
    if(den>0)dsz=c->pointSize*fsqrt_(1.0f/den);
    if(dsz<c->pointMin)dsz=c->pointMin;
    if(c->pointMax>0&&dsz>c->pointMax)dsz=c->pointMax; }
  sz=(int)(dsz+0.5f);
  float zoff=c->polyOffPoint?c->polyZOff:0;
  if(sz<1)sz=1; if(sz>64)sz=64; lo=-(sz/2); hi=lo+sz-1;
  for(yy=lo;yy<=hi;yy++)for(xx=lo;xx<=hi;xx++)
    plot(c,cx+xx,cy+yy,v->r+v->sr,v->g+v->sg,v->b+v->sb,v->a,v->z+zoff,v->fog);
}
#define FW_CAP (8u<<20)
#define FW_MAGIC 0x46414734u /* 4：畫面留在宿主，要用才讀回（指令 8 直接顯示、9 讀回） */
#define FW_KEPT 0x200 /* 敲門回傳：畫好了但沒讀回，c->fb 是舊的 */
static BYTE* g_fwBuf; static DWORD g_fwLen; static int g_fwEnv=-1;
static DWORD g_fwState[24]; static int g_fwStateValid;
static int fw_env(void){
  if(g_fwEnv<0){ /* 宿主掛了消費端才會在固定位址寫魔數；沒寫就是關 */
    g_fwEnv=(*(volatile DWORD*)0x00f01190==FW_MAGIC);
    if(g_fwEnv){ g_fwBuf=(BYTE*)HeapAlloc(GetProcessHeap(),0,FW_CAP+64); if(!g_fwBuf)g_fwEnv=0; } }
  return g_fwEnv;
}
static int fw_bell(Ctx*c){
  int r;
  __asm__ volatile("int $0xfa" : "=a"(r)
    : "a"(FW_MAGIC), "b"(g_fwBuf), "c"(g_fwLen), "d"(c->fb) : "memory");
  c->fbStale=(r==FW_KEPT); c->gpuFull=(r==0||r==FW_KEPT);
  if(r!=0&&r!=FW_KEPT)c->fwOff=1;
  g_fwLen=0; g_fwStateValid=0;
  return r;
}
static DWORD* fw_tail(Ctx*c){ /* 結尾指令：緩衝區尾端另留 64 位元組，不會滿 */
  if(!g_fwLen){ DWORD*p=(DWORD*)g_fwBuf; p[0]=0; p[1]=(DWORD)c->w; p[2]=(DWORD)c->h; g_fwLen=12; }
  return (DWORD*)(g_fwBuf+g_fwLen);
}
/* 只把清單送去畫，不讀回 */
static void fw_submit(Ctx*c){ g_fastP=NULL; if(c&&g_fwLen)fw_bell(c); }
static void fw_sync(Ctx*c){
  g_fastP=NULL;
  if(!c||(!g_fwLen&&!c->fbStale)||!g_fwBuf)return;
  *fw_tail(c)=9; g_fwLen+=4; fw_bell(c);
}
/* 換頁：請宿主直接把畫面放到視窗上。只有「最上層視窗、沒有子視窗、大小與畫面相同」才行，其他照原路（讀回再 StretchDIBits，會被正確裁切）。
   宿主也可能不接受（沒有顯示通道、或這個視窗正在用 GDI 疊畫）；那時它已經讀回，回 0。 */
static int fw_present(Ctx*c){
  static int looked; static HWND (WINAPI*pAnc)(HWND,DWORD); static HWND (WINAPI*pWin)(HWND,DWORD); static BOOL (WINAPI*pC2S)(HWND,LONG*); static BOOL (WINAPI*pVis)(HWND);
  HWND w; LONG rc[4],pt[2]={0,0}; DWORD*p;
  if(g_fwEnv!=1||c->fwOff||(!g_fwLen&&!c->gpuFull))return 0;
  if(!looked){ HANDLE u=GetModuleHandleA("user32.dll"); looked=1;
    if(u){ pAnc=(void*)GetProcAddress(u,"GetAncestor"); pWin=(void*)GetProcAddress(u,"GetWindow"); pC2S=(void*)GetProcAddress(u,"ClientToScreen"); pVis=(void*)GetProcAddress(u,"IsWindowVisible"); } }
  if(!pAnc||!pWin||!pC2S||!pVis)return 0;
  w=WindowFromDC(c->hdc);
  if(!w||!GetClientRect(w,rc)||rc[2]-rc[0]!=c->w||rc[3]-rc[1]!=c->h||!pVis(w)||pAnc(w,2)!=w||pWin(w,5)||!pC2S(w,pt))return 0;
  g_fastP=NULL; p=fw_tail(c); p[0]=8; p[1]=(DWORD)w; p[2]=(DWORD)pt[0]; p[3]=(DWORD)pt[1]; g_fwLen+=16;
  return fw_bell(c)==FW_KEPT;
}
/* 清單開頭固定是 op 0：寬、高 */
static DWORD* fw_alloc(Ctx*c,DWORD words){
  DWORD* p; DWORD need=words*4;
  if(g_fwLen+need>FW_CAP)fw_submit(c);
  if(!g_fwLen){ p=(DWORD*)g_fwBuf; p[0]=0; p[1]=(DWORD)c->w; p[2]=(DWORD)c->h; g_fwLen=12; }
  if(g_fwLen+need>FW_CAP)return NULL;
  p=(DWORD*)(g_fwBuf+g_fwLen); g_fwLen+=need; return p;
}
static DWORD fw_f(float f){ union{float f;DWORD u;}x; x.f=f; return x.u; }
static int fw_on(Ctx*c){
  return fw_env()&&!c->fwOff&&c->fb&&c->renderMode==0x1C00;
}
static void fw_soft_write(Ctx*c){
  if(g_fwEnv!=1||c->fwOff)return;
  fw_sync(c); c->fwOff=1;
}
static void fw_dirty_bound(DWORD target){
  Ctx*c=g_cur; int* s;
  if(!c||g_fwEnv!=1)return;
  if(target>=0x8515&&target<=0x851A)target=0x8513;
  s=unit_slot(c,c->activeTex,target);
  if(s&&*s>=0&&*s<TEX_MAX)c->texs[*s].fwSent=0;
}
static int fw_clear(Ctx*c,DWORD mask){
  DWORD* p; int i;
  if(!fw_on(c))return 0;
  if(mask&0x0400){ fw_soft_write(c); return 0; } /* 樣板緩衝：不轉送 */
  p=fw_alloc(c,13); if(!p)return 0;
  p[0]=3; p[1]=mask; p[2]=fw_f(c->cr); p[3]=fw_f(c->cg); p[4]=fw_f(c->cb); p[5]=fw_f(c->ca);
  p[6]=fw_f(c->clearDepth);
  p[7]=0; for(i=0;i<4;i++)if(c->cmask[i])p[7]|=1u<<i;
  p[8]=c->scissorTest?1:0;
  p[9]=(DWORD)c->scx; p[10]=(DWORD)(c->h-c->scy-c->sch); p[11]=(DWORD)c->scw;
  p[12]=(DWORD)c->sch;
  return 1;
}
/* 目前狀態能不能由宿主畫；能就把（變過的）貼圖與狀態排進清單 */
static int fw_state(Ctx*c){
  DWORD st[24]; DWORD* p; Tex*tx=NULL; int i,slot=-1;
  if(c->stencilTest||c->polyStippleOn||c->logicOpOn||c->activeQuery)return 0;
  for(i=1;i<4;i++)if(tex_active_u(c,i))return 0;
  if(tex_active_u(c,0)){
    if(unit_tex3d(c,0)||unit_texcube(c,0))return 0;
    slot=*unit_slot(c,0,0x0DE1); if(slot<0||slot>=TEX_MAX)return 0;
    tx=&c->texs[slot];
    if(!tx->rgba||tx->w<=0||tx->h<=0||tx->cmpMode||(DWORD)tx->w*tx->h>(FW_CAP/8))return 0;
    if(c->texEnvMode!=0x2100&&c->texEnvMode!=0x1E01&&c->texEnvMode!=0x2101)return 0;
    if(!tx->fwSent){
      DWORD px=(DWORD)tx->w*tx->h;
      p=fw_alloc(c,4+px); if(!p)return 0;
      p[0]=1; p[1]=(DWORD)slot|c->fwId; p[2]=(DWORD)tx->w; p[3]=(DWORD)tx->h;
      { DWORD* src=(DWORD*)tx->rgba; DWORD k; for(k=0;k<px;k++)p[4+k]=src[k]; }
      tx->fwSent=1;
    }
  }
  st[0]=(c->depthTest&&c->zb)?1:0; st[1]=(DWORD)c->depthFunc; st[2]=c->depthMask?1:0;
  st[3]=c->blend?1:0; st[4]=(DWORD)c->blendSrc; st[5]=(DWORD)c->blendDst;
  st[6]=(DWORD)c->blendSrcA; st[7]=(DWORD)c->blendDstA; st[8]=(DWORD)c->blendEq;
  st[9]=c->alphaTest?(DWORD)c->alphaFunc:0; st[10]=fw_f(c->alphaRef);
  st[11]=slot<0?(DWORD)-1:((DWORD)slot|c->fwId); st[12]=tx?(DWORD)c->texEnvMode:0;
  st[13]=tx?(DWORD)((tx->magF==0x2601?1:0)):0;
  st[14]=tx?(DWORD)tx->wrapS:0; st[15]=tx?(DWORD)tx->wrapT:0;
  st[16]=c->scissorTest?1:0; st[17]=(DWORD)c->scx; st[18]=(DWORD)(c->h-c->scy-c->sch);
  st[19]=(DWORD)c->scw; st[20]=(DWORD)c->sch;
  st[21]=0; for(i=0;i<4;i++)if(c->cmask[i])st[21]|=1u<<i;
  st[22]=c->fog?(DWORD)c->fogMode:0; st[23]=0;
  for(i=0;i<24;i++)if(!g_fwStateValid||st[i]!=g_fwState[i])break;
  if(i<24||!g_fwLen||c->fog){
    p=fw_alloc(c,32); if(!p)return 0;
    p[0]=2; for(i=0;i<24;i++){ p[1+i]=st[i]; g_fwState[i]=st[i]; }
    p[25]=fw_f(c->fogColor[0]); p[26]=fw_f(c->fogColor[1]); p[27]=fw_f(c->fogColor[2]);
    p[28]=fw_f(c->fogDensity); p[29]=fw_f(c->fogStart); p[30]=fw_f(c->fogEnd); p[31]=0;
    if(!g_fwStateValid)g_fwStateValid=1;
  }
  return 1;
}
static int fw_tri(Ctx*c,Vert*a,Vert*b,Vert*d){
  Vert* v[3]; DWORD* p; int i,flat;
  if(!fw_on(c))return 0;
  if(!fw_state(c))goto soft;
  { DWORD before=g_fwLen;
    p=fw_alloc(c,1+3*11); if(!p)goto soft;
    if(g_fwLen<before){ g_fwStateValid=0; g_fwLen=12; return fw_tri(c,a,b,d); } /* 滿了剛送出：狀態重發 */
  }
  p[0]=5; v[0]=a; v[1]=b; v[2]=d; flat=(c->shadeModel==0x1D00);
  for(i=0;i<3;i++){ Vert*q=v[i]; DWORD*o=p+1+i*11; float dep;
    dep=c->depthNear+(c->depthFar-c->depthNear)*(q->z+(c->polyOffFill?c->polyZOff:0)+1)*0.5f;
    if(dep<0)dep=0;
    if(dep>1)dep=1;
    o[0]=fw_f(c->vx+(q->x+1)*0.5f*c->vw);
    o[1]=fw_f(c->h-(c->vy+(q->y+1)*0.5f*c->vh));
    o[2]=fw_f(dep); o[3]=fw_f(q->fog);
    o[4]=fw_f(flat?(c->flatOverride?c->flatR:d->r):q->r);
    o[5]=fw_f(flat?(c->flatOverride?c->flatG:d->g):q->g);
    o[6]=fw_f(flat?(c->flatOverride?c->flatB:d->b):q->b);
    o[7]=fw_f(flat?(c->flatOverride?c->flatA:d->a):q->a);
    o[8]=fw_f(q->s); o[9]=fw_f(q->t); o[10]=fw_f(q->cw>0?q->cw:1.0f);
  }
  return 1;
soft:
  fw_soft_write(c);
  return 0;
}
/* 快速路徑：glBegin 時查一次狀態，之後每個頂點只把原始座標、顏色、貼圖座標照抄進清單（10 個字，不做浮點運算）；
   座標轉換、裁切、剔除、三角化都由宿主做。查不過就照舊逐頂點算。 */
#define FW_FASTV 8192
static DWORD* g_fastHead; static Ctx* g_fastCtx; static DWORD g_fastN;
static DWORD g_fwXf[45];
static void fw_xform(Ctx*c){ /* 指令 7：模型矩陣 16、投影 16、視埠 4、深度範圍 2、剔除 3、平面著色 1 */
  const FwWord*m=(const FwWord*)c->mv,*q=(const FwWord*)c->proj; DWORD t[10]; DWORD*p; int i,same=g_fwStateValid==2;
  t[0]=(DWORD)c->vx; t[1]=(DWORD)c->vy; t[2]=(DWORD)c->vw; t[3]=(DWORD)c->vh;
  t[4]=*(const FwWord*)&c->depthNear; t[5]=*(const FwWord*)&c->depthFar;
  t[6]=c->cullTest?1:0; t[7]=(DWORD)c->cullFaceMode; t[8]=(DWORD)c->frontFace; t[9]=c->shadeModel==0x1D00;
  if(same)for(i=0;i<16;i++)if(m[i]!=g_fwXf[i]||q[i]!=g_fwXf[16+i]){ same=0; break; }
  if(same)for(i=0;i<10;i++)if(t[i]!=g_fwXf[32+i]){ same=0; break; }
  if(same)return;
  p=fw_alloc(c,43); if(!p)return; p[0]=7;
  for(i=0;i<16;i++){ p[1+i]=g_fwXf[i]=m[i]; p[17+i]=g_fwXf[16+i]=q[i]; }
  for(i=0;i<10;i++)p[33+i]=g_fwXf[32+i]=t[i];
  g_fwStateValid=2; /* 送出後歸零，矩陣也會重送 */
}
static int fw_begin(Ctx*c,int mode){
  int k; const DWORD room=(FW_FASTV*10+200)*4;
  if(mode<4||mode>9||!fw_on(c)||c->inEval)return 0;
  if(c->lighting||c->polyOffFill||c->polyModeFront!=0x1B02||c->polyModeBack!=0x1B02
     ||c->texGenOn[0]||c->texGenOn[1]||c->texGenOn[2]||c->fogCoordSrc==0x8451
     ||c->secR!=0||c->secG!=0||c->secB!=0||!c->fb)return 0;
  for(k=0;k<2;k++){
    if(g_fwLen+room>FW_CAP)fw_submit(c);
    if(c->fwOff||!fw_state(c))return 0;
    if(g_fwLen+room<=FW_CAP)break; }
  if(k==2)return 0;
  fw_xform(c);
  g_fastHead=fw_alloc(c,3); if(!g_fastHead)return 0;
  g_fastHead[0]=6; g_fastHead[1]=(DWORD)mode; g_fastHead[2]=0;
  g_fastP=(FwWord*)(g_fastHead+3); g_fastCtx=c; g_fastN=0;
  return 1;
}
#define FASTV(X,Y,Z,W) do{ if(g_fastP){ FwWord*p_=g_fastP; const Ctx*c_=g_fastCtx; if(g_fastN<FW_FASTV){ \
    p_[0]=(X); p_[1]=(Y); p_[2]=(Z); p_[3]=(W); \
    p_[4]=*(const FwWord*)&c_->vr; p_[5]=*(const FwWord*)&c_->vg; p_[6]=*(const FwWord*)&c_->vb; p_[7]=*(const FwWord*)&c_->va; \
    p_[8]=*(const FwWord*)&c_->cs; p_[9]=*(const FwWord*)&c_->ct; g_fastP=p_+10; g_fastN++; } return; } }while(0)
static int fw_end(void){
  if(!g_fastP)return 0;
  g_fastHead[2]=g_fastN; g_fwLen=(DWORD)((BYTE*)g_fastP-g_fwBuf); g_fastP=NULL;
  return 1;
}
/* 近平面裁切：穿過視點平面的多邊形除以負的 w 會翻到畫面另一側，必須在齊次座標裡先切掉。 */
static int near_out(const Vert*v){ return v->cw<=0||v->z<-1.00001f; }
static int near_clip(const Vert*in,int n,Vert*out){
  int i,k,m=0;
  for(i=0;i<n;i++){ const Vert*a=&in[i],*b=&in[(i+1)%n];
    float da=(a->z+1)*a->cw, db=(b->z+1)*b->cw;
    if(da>=0&&a->cw>0)out[m++]=*a;
    if((da>=0)!=(db>=0)){ float t=da/(da-db),w=a->cw+(b->cw-a->cw)*t; Vert*o=&out[m++];
      if(w<1e-6f)w=1e-6f;
      *o=*a;
#define NC_L(f) o->f=a->f+(b->f-a->f)*t
      NC_L(r);NC_L(g);NC_L(b);NC_L(a);NC_L(s);NC_L(t);NC_L(rr);NC_L(fog);NC_L(sr);NC_L(sg);NC_L(sb);
      for(k=0;k<3;k++){ NC_L(us[k]);NC_L(ut[k]);NC_L(ur[k]); }
#undef NC_L
      o->x=(a->x*a->cw+(b->x*b->cw-a->x*a->cw)*t)/w;
      o->y=(a->y*a->cw+(b->y*b->cw-a->y*a->cw)*t)/w;
      o->z=-1; o->cw=w; if(da<0)o->edge=a->edge; else o->edge=0; } }
  return m;
}
static void tri_raw(Ctx*c,Vert*a,Vert*b,Vert*d){
  float ax=c->vx+(a->x+1)*0.5f*c->vw, ay=c->h-(c->vy+(a->y+1)*0.5f*c->vh);
  float bx=c->vx+(b->x+1)*0.5f*c->vw, by=c->h-(c->vy+(b->y+1)*0.5f*c->vh);
  float dx=c->vx+(d->x+1)*0.5f*c->vw, dy=c->h-(c->vy+(d->y+1)*0.5f*c->vh);
  float area=edge(ax,ay,bx,by,dx,dy); float invArea; int x,y,x0,x1,y0,y1;
  float qa=0,qb=0,qd=0; int persp=(a->cw!=b->cw||b->cw!=d->cw)&&a->cw>0&&b->cw>0&&d->cw>0; /* 屬性要透視校正，深度不用 */
  float mnx=ax<bx?(ax<dx?ax:dx):(bx<dx?bx:dx), mxx=ax>bx?(ax>dx?ax:dx):(bx>dx?bx:dx);
  float mny=ay<by?(ay<dy?ay:dy):(by<dy?by:dy), mxy=ay>by?(ay>dy?ay:dy):(by>dy?by:dy);
  if(area==0)return; invArea=1.0f/area;
  { float sa=(b->x-a->x)*(d->y-a->y)-(b->y-a->y)*(d->x-a->x);
    int front=(c->frontFace==0x0900)?(sa<0):(sa>0);
    int pmode=front?c->polyModeFront:c->polyModeBack;
    float mz;
    if(c->cullTest&&(c->cullFaceMode==0x0408||
        (c->cullFaceMode==0x0404&&front)||
        (c->cullFaceMode==0x0405&&!front)))return;
    mz=a->z-b->z; if(mz<0)mz=-mz;
    { float t2=a->z-d->z; if(t2<0)t2=-t2; if(t2>mz)mz=t2; }
    c->polyZOff=c->polyOffFactor*mz*0.5f
      +c->polyOffUnits*(2.0f/16777216.0f);
    if(pmode==0x1B00){ point_stamp(c,a); point_stamp(c,b);
      point_stamp(c,d); return; }
    if(pmode==0x1B01){ if(a->edge)line(c,a,b); if(b->edge)line(c,b,d);
      if(d->edge)line(c,d,a); return; }
  }
  if(fw_tri(c,a,b,d))return;
  { int uu; float dw0x=(by-dy)*invArea, dw0y=(dx-bx)*invArea;
    float dw1x=(dy-ay)*invArea, dw1y=(ax-dx)*invArea;
    for(uu=0;uu<4;uu++){ float sa,ta,sb,tb,sd,td,dsx,dsy,dtx,dty,rho;
      c->triUact[uu]=tex_active_u(c,uu); c->triRho[uu]=0;
      if(!c->triUact[uu])continue;
      if(uu==0){ sa=a->s;ta=a->t;sb=b->s;tb=b->t;sd=d->s;td=d->t; }
      else { int ui=uu-1; sa=a->us[ui];ta=a->ut[ui];sb=b->us[ui];
        tb=b->ut[ui];sd=d->us[ui];td=d->ut[ui]; }
      dsx=dw0x*(sa-sd)+dw1x*(sb-sd); dsy=dw0y*(sa-sd)+dw1y*(sb-sd);
      dtx=dw0x*(ta-td)+dw1x*(tb-td); dty=dw0y*(ta-td)+dw1y*(tb-td);
      if(dsx<0)dsx=-dsx; if(dsy<0)dsy=-dsy;
      if(dtx<0)dtx=-dtx; if(dty<0)dty=-dty;
      rho=dsx; if(dsy>rho)rho=dsy; if(dtx>rho)rho=dtx;
      if(dty>rho)rho=dty; c->triRho[uu]=rho; } }
  x0=(int)mnx; x1=(int)mxx+1; y0=(int)mny; y1=(int)mxy+1;
  if(x0<0)x0=0; if(y0<0)y0=0; if(x1>c->w)x1=c->w; if(y1>c->h)y1=c->h;
  if(persp){ qa=1.0f/a->cw; qb=1.0f/b->cw; qd=1.0f/d->cw; }
  c->inPolyFill=1;
  for(y=y0;y<y1;y++)for(x=x0;x<x1;x++){
    float w0=edge(bx,by,dx,dy,x+0.5f,y+0.5f)*invArea;
    float w1=edge(dx,dy,ax,ay,x+0.5f,y+0.5f)*invArea;
    float w2=1-w0-w1;
    if(w0>=-0.001f&&w1>=-0.001f&&w2>=-0.001f)
      { float fr,fg,fb,fa,pz=w0*a->z+w1*b->z+w2*d->z; int unit;
        if(persp){ float qs; w0*=qa; w1*=qb; w2*=qd; qs=w0+w1+w2;
          if(qs!=0){ qs=1.0f/qs; w0*=qs; w1*=qs; w2*=qs; } }
        if(c->shadeModel==0x1D00){ fr=c->flatOverride?c->flatR:d->r;
          fg=c->flatOverride?c->flatG:d->g; fb=c->flatOverride?c->flatB:d->b;
          fa=c->flatOverride?c->flatA:d->a; }
        else { fr=w0*a->r+w1*b->r+w2*d->r; fg=w0*a->g+w1*b->g+w2*d->g;
          fb=w0*a->b+w1*b->b+w2*d->b; fa=w0*a->a+w1*b->a+w2*d->a; }
        { float prim[4]; prim[0]=fr;prim[1]=fg;prim[2]=fb;prim[3]=fa;
        for(unit=0;unit<4;unit++){ float tc[4]; int mode; const float*ec;
          float ss,tt,rrr;
          if(!c->triUact[unit])continue;
          if(unit==0){ ss=w0*a->s+w1*b->s+w2*d->s;
            tt=w0*a->t+w1*b->t+w2*d->t; rrr=w0*a->rr+w1*b->rr+w2*d->rr;
            mode=c->texEnvMode; ec=c->texEnvColor; }
          else { int ui=unit-1;
            ss=w0*a->us[ui]+w1*b->us[ui]+w2*d->us[ui];
            tt=w0*a->ut[ui]+w1*b->ut[ui]+w2*d->ut[ui];
            rrr=w0*a->ur[ui]+w1*b->ur[ui]+w2*d->ur[ui];
            mode=c->utexEnvMode[ui]; ec=c->utexEnvColor[ui]; }
          tex_sample_u(c,unit,ss,tt,rrr,tc);
          if(mode==0x8570){ /* COMBINE */
            float prev[4],argRgb[3][3],argA[3],tmpC[4],dp=0;
            int k2,j2,need,fnR=c->combRgb[unit],fnA=c->combAlpha[unit];
            prev[0]=fr;prev[1]=fg;prev[2]=fb;prev[3]=fa;
            argA[0]=argA[1]=argA[2]=0;
            need=(fnR==0x1E01)?1:(fnR==0x8575)?3:2;
            { int na=(fnA==0x1E01)?1:(fnA==0x8575)?3:2;
              if(na>need)need=na; }
            for(k2=0;k2<need;k2++){ const float*srcP; int sRgb,sA,op,pass;
              sRgb=c->combSrcRgb[unit][k2]; sA=c->combSrcAlpha[unit][k2];
              for(pass=0;pass<2;pass++){ int s=pass?sA:sRgb;
                if(pass&&sA==sRgb)break;
                srcP= s==0x1702?tc : s==0x8576?ec
                    : s==0x8577?prim : prev;
                if(s>=0x84C0&&s<=0x84C3){ int su=s-0x84C0;
                  if(su==unit)srcP=tc;
                  else { float su2,sv2,sr2;
                    if(su==0){ su2=w0*a->s+w1*b->s+w2*d->s;
                      sv2=w0*a->t+w1*b->t+w2*d->t;
                      sr2=w0*a->rr+w1*b->rr+w2*d->rr; }
                    else { int ui2=su-1;
                      su2=w0*a->us[ui2]+w1*b->us[ui2]+w2*d->us[ui2];
                      sv2=w0*a->ut[ui2]+w1*b->ut[ui2]+w2*d->ut[ui2];
                      sr2=w0*a->ur[ui2]+w1*b->ur[ui2]+w2*d->ur[ui2]; }
                    tex_sample_u(c,su,su2,sv2,sr2,tmpC); srcP=tmpC; } }
                if(pass==0){ op=c->combOpRgb[unit][k2];
                  if(op==0x0300){ argRgb[k2][0]=srcP[0];
                    argRgb[k2][1]=srcP[1]; argRgb[k2][2]=srcP[2]; }
                  else if(op==0x0301){ argRgb[k2][0]=1-srcP[0];
                    argRgb[k2][1]=1-srcP[1]; argRgb[k2][2]=1-srcP[2]; }
                  else { float av=op==0x0303?1-srcP[3]:srcP[3];
                    argRgb[k2][0]=argRgb[k2][1]=argRgb[k2][2]=av; } } }
              op=c->combOpAlpha[unit][k2];
              argA[k2]= op==0x0303?1-srcP[3] : srcP[3]; }
            { float out[3];
              if(fnR==0x86AE||fnR==0x86AF){
                for(j2=0;j2<3;j2++)
                  dp+=(argRgb[0][j2]-0.5f)*(argRgb[1][j2]-0.5f);
                dp*=4; out[0]=out[1]=out[2]=dp; }
              else for(j2=0;j2<3;j2++){
                float A=argRgb[0][j2],B=argRgb[1][j2];
                out[j2]= fnR==0x1E01?A
                  : fnR==0x0104?A+B
                  : fnR==0x8574?A+B-0.5f
                  : fnR==0x84E7?A-B
                  : fnR==0x8575?A*argA[2]+B*(1-argA[2])
                  : A*B; }
              fr=out[0]*c->combRgbScale[unit];
              fg=out[1]*c->combRgbScale[unit];
              fb=out[2]*c->combRgbScale[unit];
              if(fr<0)fr=0; if(fr>1)fr=1;
              if(fg<0)fg=0; if(fg>1)fg=1;
              if(fb<0)fb=0; if(fb>1)fb=1; }
            { float A=argA[0],B=argA[1];
              if(fnR==0x86AF)fa=dp;
              else fa= fnA==0x1E01?A
                : fnA==0x0104?A+B
                : fnA==0x8574?A+B-0.5f
                : fnA==0x84E7?A-B
                : fnA==0x8575?A*argA[2]+B*(1-argA[2])
                : A*B;
              fa*=c->combAlphaScale[unit];
              if(fa<0)fa=0; if(fa>1)fa=1; } }
          else if(mode==0x1E01){ fr=tc[0];fg=tc[1];fb=tc[2];fa=tc[3]; }
          else if(mode==0x2101){ fr=fr*(1-tc[3])+tc[0]*tc[3];
            fg=fg*(1-tc[3])+tc[1]*tc[3]; fb=fb*(1-tc[3])+tc[2]*tc[3]; }
          else if(mode==0x0BE2){ fr=fr*(1-tc[0])+ec[0]*tc[0];
            fg=fg*(1-tc[1])+ec[1]*tc[1];
            fb=fb*(1-tc[2])+ec[2]*tc[2]; fa=fa*tc[3]; }
          else if(mode==0x0104){ fr+=tc[0];fg+=tc[1];fb+=tc[2];
            fa=fa*tc[3]; }
          else { fr*=tc[0];fg*=tc[1];fb*=tc[2];fa*=tc[3]; } } }
        fr+=w0*a->sr+w1*b->sr+w2*d->sr; fg+=w0*a->sg+w1*b->sg+w2*d->sg;
        fb+=w0*a->sb+w1*b->sb+w2*d->sb;
        plot(c,x,y,fr,fg,fb,fa,pz+(c->polyOffFill?c->polyZOff:0),w0*a->fog+w1*b->fog+w2*d->fog); }
  }
  c->inPolyFill=0;
}
static void tri(Ctx*c,Vert*a,Vert*b,Vert*d){
  Vert in[3],out[4]; int i,m,ov=c->flatOverride; float fr,fg,fb,fa;
  if(!near_out(a)&&!near_out(b)&&!near_out(d)){ tri_raw(c,a,b,d); return; }
  in[0]=*a; in[1]=*b; in[2]=*d; m=near_clip(in,3,out);
  fr=c->flatR; fg=c->flatG; fb=c->flatB; fa=c->flatA;
  if(!ov){ c->flatOverride=1; c->flatR=d->r; c->flatG=d->g; c->flatB=d->b; c->flatA=d->a; } /* 平面著色取原本的最後一點 */
  for(i=1;i+1<m;i++)tri_raw(c,&out[0],&out[i],&out[i+1]);
  c->flatOverride=ov; c->flatR=fr; c->flatG=fg; c->flatB=fb; c->flatA=fa;
}
static void line(Ctx*c,Vert*a,Vert*b){
  float ax=c->vx+(a->x+1)*0.5f*c->vw, ay=c->h-(c->vy+(a->y+1)*0.5f*c->vh);
  float bx=c->vx+(b->x+1)*0.5f*c->vw, by=c->h-(c->vy+(b->y+1)*0.5f*c->vh);
  float ddx=bx-ax, ddy=by-ay; float adx=ddx<0?-ddx:ddx, ady=ddy<0?-ddy:ddy;
  int steps=(int)(adx>ady?adx:ady)+1; int i;
  int sz=(int)(c->lineWidth+0.5f); int lo,hi,xx,yy;
  float zoff=c->polyOffLine?c->polyZOff:0;
  if(sz<1)sz=1; if(sz>64)sz=64; lo=-(sz/2); hi=lo+sz-1;
  for(i=0;i<=steps;i++){ float t=steps?(float)i/steps:0;
    int px,py;
    if(c->lineStippleOn){ int bit=((c->stipplePos+i)/
        (c->stippleFactor>0?c->stippleFactor:1))&15;
      if(!((c->stipplePattern>>bit)&1))continue; }
    px=(int)(ax+ddx*t); py=(int)(ay+ddy*t);
    for(yy=lo;yy<=hi;yy++)for(xx=lo;xx<=hi;xx++)
      plot(c,px+xx,py+yy,a->r+(b->r-a->r)*t,a->g+(b->g-a->g)*t,a->b+(b->b-a->b)*t,a->a+(b->a-a->a)*t,a->z+(b->z-a->z)*t+zoff,a->fog+(b->fog-a->fog)*t); }
  c->stipplePos+=steps+1;
}
static void poly_draw(Ctx*c,Vert*v,int n,const Vert*last){
  float sa=0; int i,front,pmode;
  if(n<3)return;
  for(i=0;i<n;i++){ Vert*p=&v[i],*q=&v[(i+1)%n];
    sa+=p->x*q->y-q->x*p->y; }
  front=(c->frontFace==0x0900)?(sa<0):(sa>0);
  if(c->cullTest&&(c->cullFaceMode==0x0408||
      (c->cullFaceMode==0x0404&&front)||
      (c->cullFaceMode==0x0405&&!front)))return;
  pmode=front?c->polyModeFront:c->polyModeBack;
  if(pmode==0x1B00){ for(i=0;i<n;i++)point_stamp(c,&v[i]); return; }
  if(pmode==0x1B01){ for(i=0;i<n;i++)
      if(v[i].edge)line(c,&v[i],&v[(i+1)%n]); return; }
  c->flatOverride=1; c->flatR=last->r; c->flatG=last->g;
  c->flatB=last->b; c->flatA=last->a;
  for(i=1;i+1<n;i++)tri_raw(c,&v[0],&v[i],&v[i+1]);
  c->flatOverride=0;
}
static void poly_prim(Ctx*c,Vert*v,int n){
  static Vert buf[130]; Vert*o=buf; int i,m; Vert last;
  if(n<3)return;
  for(i=0;i<n;i++)if(near_out(&v[i]))break;
  if(i==n){ poly_draw(c,v,n,&v[n-1]); return; }
  if(n>64){ o=(Vert*)HeapAlloc(GetProcessHeap(),0,(DWORD)(n*2)*sizeof(Vert)); if(!o)return; } /* 凹多邊形每邊最多多一點 */
  last=v[n-1]; m=near_clip(v,n,o); poly_draw(c,o,m,&last);
  if(o!=buf)HeapFree(GetProcessHeap(),0,o);
}
void WINAPI glEnd(void){ { volatile DWORD*p=gl_wst(); p[34]++; if(g_cur)p[35]+=(DWORD)g_cur->nv; } /* r744 */
  if(!(g_cur&&g_cur->inEval)){ DCmd*dc=dl_rec(DL_END); (void)dc; if(dl_skip())return; }
  Ctx*c=g_cur; int i; if(!c)return;
  if(fw_end())return;
  if(c->renderMode!=0x1C00){ sel_fb_end(c); c->nv=0; return; }
  if(c->mode==4){ for(i=0;i+2<c->nv;i+=3)poly_prim(c,&c->verts[i],3); }
  else if(c->mode==7){ for(i=0;i+3<c->nv;i+=4)poly_prim(c,&c->verts[i],4); }
  else if(c->mode==5){ for(i=0;i+2<c->nv;i++)tri(c,&c->verts[i+(i&1)],&c->verts[i+1-(i&1)],&c->verts[i+2]); }
  else if(c->mode==6){ for(i=1;i+1<c->nv;i++)tri(c,&c->verts[0],&c->verts[i],&c->verts[i+1]); }
  else if(c->mode==8){ for(i=0;i+3<c->nv;i+=2){tri(c,&c->verts[i],&c->verts[i+1],&c->verts[i+2]);tri(c,&c->verts[i+1],&c->verts[i+3],&c->verts[i+2]);} }
  else if(c->mode==9){ poly_prim(c,c->verts,c->nv); }
  else if(c->mode==1){ for(i=0;i+1<c->nv;i+=2)line(c,&c->verts[i],&c->verts[i+1]); }
  else if(c->mode==3||c->mode==2){ for(i=0;i+1<c->nv;i++)line(c,&c->verts[i],&c->verts[i+1]); }
  else if(c->mode==0){ for(i=0;i<c->nv;i++)point_stamp(c,&c->verts[i]); }
  c->nv=0;
}
static float fln_(float x){ /* ln x, x>0 */
  unsigned bits; int e; float m,u,u2,s;
  if(x<=0)return -80;
  bits=*(unsigned*)&x; e=(int)((bits>>23)&0xFF)-127;
  bits=(bits&0x007FFFFF)|0x3F800000u; m=*(float*)&bits; /* [1,2) */
  if(m>1.41421356f){ m*=0.5f; e++; }
  u=(m-1)/(m+1); u2=u*u;
  s=u*(1+u2*(0.33333334f+u2*(0.2f+u2*(0.14285715f+u2*0.11111111f))));
  return 2*s+(float)e*0.69314718f;
}
static float fpow_(float x,float y){
  if(y==0)return 1; if(x<=0)return 0; if(x>=1)return 1;
  return fexp_neg(-y*fln_(x));
}
static void light_vert(Ctx*c,float ex,float ey,float ez,float*out){
  const float*m=c->mv; float n[3],r,g,b; int i,k;
  float mAmb[4],mDif[4];
  for(k=0;k<4;k++){ mAmb[k]=c->mAmb[k]; mDif[k]=c->mDif[k]; }
  if(c->colorMat){ mDif[0]=c->vr;mDif[1]=c->vg;mDif[2]=c->vb;mDif[3]=c->va; }
  /* normal: upper 3x3 of mv (exact for rotation/uniform scale) */
  n[0]=m[0]*c->nx+m[4]*c->ny+m[8]*c->nz;
  n[1]=m[1]*c->nx+m[5]*c->ny+m[9]*c->nz;
  n[2]=m[2]*c->nx+m[6]*c->ny+m[10]*c->nz;
  if(c->normalizeN){ float l=fsqrt_(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]);
    if(l>0){ n[0]/=l;n[1]/=l;n[2]/=l; } }
  r=c->mEmi[0]+c->lmAmb[0]*mAmb[0];
  g=c->mEmi[1]+c->lmAmb[1]*mAmb[1];
  b=c->mEmi[2]+c->lmAmb[2]*mAmb[2];
  for(i=0;i<8;i++){ Light*L=&c->lights[i]; float lv[3],dist=0,att=1,ndl,spot=1;
    if(!L->on)continue;
    r+=L->amb[0]*mAmb[0]; g+=L->amb[1]*mAmb[1]; b+=L->amb[2]*mAmb[2];
    if(L->pos[3]==0){ float l=fsqrt_(L->pos[0]*L->pos[0]+L->pos[1]*L->pos[1]+L->pos[2]*L->pos[2]);
      if(l==0)continue; lv[0]=L->pos[0]/l;lv[1]=L->pos[1]/l;lv[2]=L->pos[2]/l; }
    else { lv[0]=L->pos[0]-ex;lv[1]=L->pos[1]-ey;lv[2]=L->pos[2]-ez;
      dist=fsqrt_(lv[0]*lv[0]+lv[1]*lv[1]+lv[2]*lv[2]);
      if(dist==0)continue; lv[0]/=dist;lv[1]/=dist;lv[2]/=dist;
      att=1.0f/(L->attC+L->attL*dist+L->attQ*dist*dist);
      if(L->spotCut<180){ float sd=-(lv[0]*L->spotDir[0]+lv[1]*L->spotDir[1]+lv[2]*L->spotDir[2]);
        float sl=fsqrt_(L->spotDir[0]*L->spotDir[0]+L->spotDir[1]*L->spotDir[1]+L->spotDir[2]*L->spotDir[2]);
        float cosCut; /* cos via series on radians */
        { float a=L->spotCut*0.0174532925f,a2=a*a;
          cosCut=1-a2*0.5f+a2*a2*0.041666668f-a2*a2*a2*0.0013888889f; }
        if(sl==0||sd/sl<cosCut)continue;
        spot=fpow_(sd/sl,L->spotExp); } }
    ndl=n[0]*lv[0]+n[1]*lv[1]+n[2]*lv[2];
    if(ndl>0){ float s=att*spot*ndl;
      r+=s*L->dif[0]*mDif[0]; g+=s*L->dif[1]*mDif[1]; b+=s*L->dif[2]*mDif[2];
      { float v[3],h[3],hl,ndh;
        if(c->localViewer){ float vl=fsqrt_(ex*ex+ey*ey+ez*ez);
          if(vl==0){v[0]=0;v[1]=0;v[2]=1;} else {v[0]=-ex/vl;v[1]=-ey/vl;v[2]=-ez/vl;} }
        else { v[0]=0;v[1]=0;v[2]=1; }
        h[0]=lv[0]+v[0];h[1]=lv[1]+v[1];h[2]=lv[2]+v[2];
        hl=fsqrt_(h[0]*h[0]+h[1]*h[1]+h[2]*h[2]);
        if(hl>0){ ndh=(n[0]*h[0]+n[1]*h[1]+n[2]*h[2])/hl;
          if(ndh>0){ float sp=att*spot*fpow_(ndh,c->mShine);
            r+=sp*L->spec[0]*c->mSpec[0]; g+=sp*L->spec[1]*c->mSpec[1];
            b+=sp*L->spec[2]*c->mSpec[2]; } } } }
  }
  out[0]=r;out[1]=g;out[2]=b;out[3]=mDif[3];
}
/* texgen (GL 1.1): OBJECT_LINEAR plane.obj, EYE_LINEAR eyePlane.eye
   (eye plane stored as p*inv(MV at glTexGen time)), SPHERE_MAP from
   eye normal + eye vertex direction. Only s/t are sampled by this
   shim, so generated r/q have no consumer yet. */
static void texgen_apply(Ctx*c,Vert*v,float x,float y,float z,float w,
                         float ex,float ey,float ez,float ew){
  int k; float sph[2],refl[3],normv[3]; int haveSph=0;
  for(k=0;k<3;k++){ float g; const float*p;
    if(!c->texGenOn[k])continue;
    if(c->texGenMode[k]==0x2402||c->texGenMode[k]==0x8511
       ||c->texGenMode[k]==0x8512){
      if(!haveSph){ const float*m=c->mv; float n[3],u[3],f[3],l,d,mm,iw;
        n[0]=m[0]*c->nx+m[4]*c->ny+m[8]*c->nz;
        n[1]=m[1]*c->nx+m[5]*c->ny+m[9]*c->nz;
        n[2]=m[2]*c->nx+m[6]*c->ny+m[10]*c->nz;
        if(c->normalizeN){ l=fsqrt_(n[0]*n[0]+n[1]*n[1]+n[2]*n[2]);
          if(l>0){ n[0]/=l;n[1]/=l;n[2]/=l; } }
        iw=(ew!=0)?1.0f/ew:1; u[0]=ex*iw;u[1]=ey*iw;u[2]=ez*iw;
        l=fsqrt_(u[0]*u[0]+u[1]*u[1]+u[2]*u[2]);
        if(l>0){ u[0]/=l;u[1]/=l;u[2]/=l; }
        d=u[0]*n[0]+u[1]*n[1]+u[2]*n[2];
        f[0]=u[0]-2*d*n[0]; f[1]=u[1]-2*d*n[1]; f[2]=u[2]-2*d*n[2];
        refl[0]=f[0]; refl[1]=f[1]; refl[2]=f[2];
        normv[0]=n[0]; normv[1]=n[1]; normv[2]=n[2];
        mm=2*fsqrt_(f[0]*f[0]+f[1]*f[1]+(f[2]+1)*(f[2]+1));
        if(mm==0){ sph[0]=0.5f; sph[1]=0.5f; }
        else { sph[0]=f[0]/mm+0.5f; sph[1]=f[1]/mm+0.5f; }
        haveSph=1; }
      g=(c->texGenMode[k]==0x8512)?refl[k]
        :((c->texGenMode[k]==0x8511)?normv[k]:sph[k]);
    } else if(c->texGenMode[k]==0x2401){ p=c->texGenPlane[k];
      g=p[0]*x+p[1]*y+p[2]*z+p[3]*w;
    } else { p=c->texGenEyePlane[k];
      g=p[0]*ex+p[1]*ey+p[2]*ez+p[3]*ew; }
    if(k==0)v->s=g; else if(k==1)v->t=g; else v->rr=g; }
}
static void vert_w(float x,float y,float z,float w){
  Ctx*c=g_cur; Vert*v; float ex,ey,ez,ew,cx,cy,cz,cw; const float*m;
  FASTV(*(FwWord*)&x,*(FwWord*)&y,*(FwWord*)&z,*(FwWord*)&w);
  if(c&&!c->inEval){ DCmd*dc=dl_rec(DL_VERTEX);
    if(dc){dc->f[0]=x;dc->f[1]=y;dc->f[2]=z;dc->f[3]=w;}
    if(dl_skip())return; }
  if(!c||c->nv>=8192)return;
  m=c->mv;
  ex=m[0]*x+m[4]*y+m[8]*z+m[12]*w; ey=m[1]*x+m[5]*y+m[9]*z+m[13]*w;
  ez=m[2]*x+m[6]*y+m[10]*z+m[14]*w; ew=m[3]*x+m[7]*y+m[11]*z+m[15]*w;
  m=c->proj;
  cx=m[0]*ex+m[4]*ey+m[8]*ez+m[12]*ew; cy=m[1]*ex+m[5]*ey+m[9]*ez+m[13]*ew;
  cz=m[2]*ex+m[6]*ey+m[10]*ez+m[14]*ew; cw=m[3]*ex+m[7]*ey+m[11]*ez+m[15]*ew;
  if(cw>-1e-6f&&cw<1e-6f)cw=1e-6f;
  cx/=cw; cy/=cw; cz/=cw;
  v=&c->verts[c->nv++]; v->x=cx;v->y=cy;v->z=cz;v->s=c->cs;v->t=c->ct;v->rr=c->crr;
  { int ui; for(ui=0;ui<3;ui++){ v->us[ui]=c->ucs[ui]; v->ut[ui]=c->uct[ui];
      v->ur[ui]=c->ucrr[ui]; } }v->cw=cw;v->edge=c->edgeFlag;v->sr=c->secR;v->sg=c->secG;v->sb=c->secB;
  v->fog=(c->fogCoordSrc==0x8451)?c->fogCoordCur:((ew!=0)?-(ez/ew):0);
  texgen_apply(c,v,x,y,z,w,ex,ey,ez,ew);
  if(c->lighting){ float lc[4]; float iw=(ew!=0)?1.0f/ew:1;
    light_vert(c,ex*iw,ey*iw,ez*iw,lc);
    v->r=lc[0];v->g=lc[1];v->b=lc[2];v->a=lc[3]; }
  else { v->r=c->vr;v->g=c->vg;v->b=c->vb;v->a=c->va; }
}
static void vert(float x,float y,float z){ vert_w(x,y,z,1); }
void WINAPI glVertex2d(double x,double y){ vert((float)x,(float)y,0); }
void WINAPI glVertex3d(double x,double y,double z){ vert((float)x,(float)y,(float)z); }
void WINAPI glVertex2f(float x,float y){ FASTV(*(FwWord*)&x,*(FwWord*)&y,0,0x3F800000u); vert(x,y,0); }
void WINAPI glVertex3f(float x,float y,float z){ FASTV(*(FwWord*)&x,*(FwWord*)&y,*(FwWord*)&z,0x3F800000u); vert(x,y,z); }
void WINAPI glVertex2i(int x,int y){ vert((float)x,(float)y,0); }
void WINAPI glVertex3i(int x,int y,int z){ vert((float)x,(float)y,(float)z); }
static void set_texcoord(Ctx*c,int unit,float s,float t,float r){
  if(unit<=0){ c->cs=s;c->ct=t;c->crr=r; }
  else { if(unit>3)unit=3; c->ucs[unit-1]=s;c->uct[unit-1]=t;
    c->ucrr[unit-1]=r; } }
void WINAPI glTexCoord2f(float s,float t){ DCmd*dc=dl_rec(DL_TEXCOORD); if(dc){dc->f[0]=s;dc->f[1]=t;dc->f[2]=0;} if(dl_skip())return; if(g_cur)set_texcoord(g_cur,g_cur->activeTex,s,t,0); }
void WINAPI glTexCoord2d(double s,double t){ glTexCoord2f((float)s,(float)t); }
void WINAPI glNormal3f(float x,float y,float z){ DCmd*dc=dl_rec(DL_NORMAL); if(dc){dc->f[0]=x;dc->f[1]=y;dc->f[2]=z;} if(dl_skip())return; if(g_cur){g_cur->nx=x;g_cur->ny=y;g_cur->nz=z;} }
void WINAPI glNormal3d(double x,double y,double z){ glNormal3f((float)x,(float)y,(float)z); }
/* ---- pixel path (GL 1.1): raster position, Draw/Read/CopyPixels,
   Bitmap, PixelStore/Zoom/Transfer/Map. fb is top-down ARGB; GL
   window y is bottom-up, converted at write/read. Color pixels go
   through plot() so scissor/alpha/stencil/depth/blend/color-mask
   apply. Pixel maps default to identity tables (spec default size
   is 1; identity is the useful behavior for old apps). */
static float ffloor_(float x){ int i=(int)x;
  return (x<0&&x!=(float)i)?(float)(i-1):(float)i; }
static float fclamp01(float x){ return x<0?0:(x>1?1:x); }
static int pix_comps(DWORD f){
  switch(f){
    case 0x1907: case 0x80E0: return 3;
    case 0x1908: case 0x80E1: return 4;
    case 0x190A: return 2;
    default: return 1; } }
static int pix_tsize(DWORD t){
  switch(t){
    case 0x1400: case 0x1401: case 0x8032: case 0x8362: return 1;
    case 0x1402: case 0x1403: case 0x1407: case 0x8033: case 0x8034:
    case 0x8363: case 0x8364: case 0x8365: case 0x8366: return 2;
    case 0x1408: return 3;
    case 0x140A: return 8;
    default: return 4; } }
static int pix_bpp_bits(DWORD f,DWORD t){
  if(t==0x1A00)return 1;
  if(t==0x8032||t==0x8362)return 8;
  if(t==0x8033||t==0x8034||t==0x8363||t==0x8364||t==0x8365||t==0x8366)return 16;
  if(t==0x8035||t==0x8036||t==0x8367||t==0x8368)return 32;
  return pix_comps(f)*pix_tsize(t)*8; }
static int pix_stride(int w,DWORD f,DWORD t,int align,int rowLen){
  int row=rowLen?rowLen:w; int bytes=(row*pix_bpp_bits(f,t)+7)/8;
  if(align>1)bytes=((bytes+align-1)/align)*align;
  return bytes; }
static DWORD pix_read_uint(const BYTE*p,int n,int swap){
  DWORD v=0; int k;
  if(swap){ for(k=0;k<n;k++)v=(v<<8)|p[k]; }
  else { for(k=n-1;k>=0;k--)v=(v<<8)|p[k]; }
  return v; }
static float pix_comp(const BYTE*p,DWORD t,int swap){
  switch(t){
    case 0x1400: { int v=(signed char)p[0]; return v<0?0:v/127.0f; }
    case 0x1401: return p[0]/255.0f;
    case 0x1402: case 0x1407: { int v=(short)pix_read_uint(p,2,swap);
      return v<0?0:v/32767.0f; }
    case 0x1403: return pix_read_uint(p,2,swap)/65535.0f;
    case 0x1404: case 0x1409: { int v=(int)pix_read_uint(p,4,swap);
      return v<0?0:(float)(v/2147483647.0); }
    case 0x1405: return (float)(pix_read_uint(p,4,swap)/4294967295.0);
    case 0x1406: { DWORD u=pix_read_uint(p,4,swap); float v;
      *(DWORD*)&v=u; return v; }
    case 0x140A: { double d; DWORD lo=pix_read_uint(p,4,swap);
      DWORD hi=pix_read_uint(p+4,4,swap); DWORD*dp=(DWORD*)&d;
      if(swap){ dp[0]=hi; dp[1]=lo; } else { dp[0]=lo; dp[1]=hi; }
      return (float)d; }
    case 0x1408: return pix_read_uint(p,3,swap)/16777215.0f;
    default: return p[0]/255.0f; } }
static void pix_fetch(Ctx*c,const BYTE*p,DWORD f,DWORD t,int swap,
                      float*rgba,float*idxv){
  float v[4]={0,0,0,1}; int k,nc=pix_comps(f);
  rgba[0]=0;rgba[1]=0;rgba[2]=0;rgba[3]=1; *idxv=0;
  if(t==0x8032||t==0x8362||t==0x8033||t==0x8034||t==0x8035||t==0x8036||
     t==0x8363||t==0x8364||t==0x8365||t==0x8366||t==0x8367||t==0x8368){
    DWORD u=pix_read_uint(p,pix_tsize(t),swap);
    float ch[4]={0,0,0,1};
    switch(t){
      case 0x8032: ch[0]=((u>>5)&7)/7.0f; ch[1]=((u>>2)&7)/7.0f;
        ch[2]=(u&3)/3.0f; break;
      case 0x8362: ch[2]=((u>>6)&3)/3.0f; ch[1]=((u>>3)&7)/7.0f;
        ch[0]=(u&7)/7.0f; break;
      case 0x8363: ch[0]=((u>>11)&31)/31.0f; ch[1]=((u>>5)&63)/63.0f;
        ch[2]=(u&31)/31.0f; break;
      case 0x8364: ch[2]=((u>>11)&31)/31.0f; ch[1]=((u>>5)&63)/63.0f;
        ch[0]=(u&31)/31.0f; break;
      case 0x8033: ch[0]=((u>>12)&15)/15.0f; ch[1]=((u>>8)&15)/15.0f;
        ch[2]=((u>>4)&15)/15.0f; ch[3]=(u&15)/15.0f; break;
      case 0x8365: ch[3]=((u>>12)&15)/15.0f; ch[2]=((u>>8)&15)/15.0f;
        ch[1]=((u>>4)&15)/15.0f; ch[0]=(u&15)/15.0f; break;
      case 0x8034: ch[0]=((u>>11)&31)/31.0f; ch[1]=((u>>6)&31)/31.0f;
        ch[2]=((u>>1)&31)/31.0f; ch[3]=(float)(u&1); break;
      case 0x8366: ch[3]=((u>>15)&1)?1.0f:0.0f; ch[2]=((u>>10)&31)/31.0f;
        ch[1]=((u>>5)&31)/31.0f; ch[0]=(u&31)/31.0f; break;
      case 0x8035: ch[0]=((u>>24)&255)/255.0f; ch[1]=((u>>16)&255)/255.0f;
        ch[2]=((u>>8)&255)/255.0f; ch[3]=(u&255)/255.0f; break;
      case 0x8367: ch[3]=((u>>24)&255)/255.0f; ch[2]=((u>>16)&255)/255.0f;
        ch[1]=((u>>8)&255)/255.0f; ch[0]=(u&255)/255.0f; break;
      case 0x8036: ch[0]=((u>>22)&1023)/1023.0f;
        ch[1]=((u>>12)&1023)/1023.0f; ch[2]=((u>>2)&1023)/1023.0f;
        ch[3]=(u&3)/3.0f; break;
      default: ch[3]=((u>>30)&3)/3.0f; ch[2]=((u>>20)&1023)/1023.0f;
        ch[1]=((u>>10)&1023)/1023.0f; ch[0]=(u&1023)/1023.0f; break; }
    if(f==0x80E0||f==0x80E1){ rgba[0]=ch[2];rgba[1]=ch[1];rgba[2]=ch[0];
      rgba[3]=ch[3]; }
    else { rgba[0]=ch[0];rgba[1]=ch[1];rgba[2]=ch[2];rgba[3]=ch[3]; }
    return; }
  for(k=0;k<nc;k++)v[k]=pix_comp(p+k*pix_tsize(t),t,swap);
  *idxv=v[0];
  switch(f){
    case 0x1902: case 0x1903: rgba[0]=v[0]; break;
    case 0x1904: rgba[1]=v[0]; break;
    case 0x1905: rgba[2]=v[0]; break;
    case 0x1906: rgba[3]=v[0]; break;
    case 0x1909: rgba[0]=rgba[1]=rgba[2]=v[0]; break;
    case 0x190A: rgba[0]=rgba[1]=rgba[2]=v[0]; rgba[3]=v[1]; break;
    case 0x80E0: rgba[0]=v[2];rgba[1]=v[1];rgba[2]=v[0]; break;
    case 0x80E1: rgba[0]=v[2];rgba[1]=v[1];rgba[2]=v[0];rgba[3]=v[3]; break;
    case 0x1900: { int ix=((int)(v[0]*255.0f+0.5f)<<c->trIndexShift)
        +c->trIndexOffset;
      if(c->mapColor){ int m=c->mapSize[2];
        ix=ix<0?0:(ix>=m?m-1:ix);
        rgba[0]=c->mapR[ix];rgba[1]=c->mapG[ix];
        rgba[2]=c->mapB[ix];rgba[3]=c->mapA[ix]; }
      else rgba[0]=rgba[1]=rgba[2]=fclamp01(ix/255.0f);
      break; }
    default: rgba[0]=v[0];rgba[1]=v[1];rgba[2]=v[2];
      if(nc>3)rgba[3]=v[3]; break; } }
static void pix_transfer(Ctx*c,float*rgba){
  int k;
  for(k=0;k<4;k++){
    float v=rgba[k]*c->trScale[k]+c->trBias[k];
    if(c->mapColor){ float*tab=k==0?c->mapR:(k==1?c->mapG:
        (k==2?c->mapB:c->mapA)); int m=c->mapSize[2+k];
      int ix=(int)(fclamp01(v)*(float)(m-1)+0.5f);
      v=tab[ix<0?0:(ix>=m?m-1:ix)]; }
    rgba[k]=v; } }
static int pix_scissor_ok(Ctx*c,int x,int gy){
  if(!c->scissorTest)return 1;
  return x>=c->scx&&x<c->scx+c->scw&&gy>=c->scy&&gy<c->scy+c->sch; }
static void pix_write_depth(Ctx*c,int x,int gy,float d){
  int idx,pass=1; float old;
  if(x<0||gy<0||x>=c->w||gy>=c->h||!c->zb)return;
  if(!pix_scissor_ok(c,x,gy))return;
  idx=(c->h-1-gy)*c->w+x; d=fclamp01(d); old=c->zb[idx];
  if(c->depthTest){
    switch(c->depthFunc){
      case 0x0200: pass=0; break;
      case 0x0201: pass=(d<old); break;
      case 0x0202: pass=(d==old); break;
      case 0x0203: pass=(d<=old); break;
      case 0x0204: pass=(d>old); break;
      case 0x0205: pass=(d!=old); break;
      case 0x0206: pass=(d>=old); break;
      default: pass=1; break; }
    if(!pass){ if(c->stencilTest&&c->sb)
      stencil_apply(c,idx,c->stencilOpDFail); return; } }
  if(c->stencilTest&&c->sb)stencil_apply(c,idx,c->stencilOpDPass);
  if(c->depthMask)c->zb[idx]=d; }
static void pix_write_stencil(Ctx*c,int x,int gy,int v){
  int idx;
  if(x<0||gy<0||x>=c->w||gy>=c->h||!c->sb)return;
  if(!pix_scissor_ok(c,x,gy))return;
  idx=(c->h-1-gy)*c->w+x;
  c->sb[idx]=(BYTE)((c->sb[idx]&~c->stencilWriteMask)|
    (v&(int)c->stencilWriteMask)); }
static void pix_dest_range(float start,float extent,int*lo,int*hi){
  float e=start+extent;
  float a=start<e?start:e, b=start<e?e:start;
  *lo=(int)ffloor_(a); *hi=(int)ffloor_(b-0.001f);
  if(extent==0)*hi=*lo-1; }
static int pix_data_size(Ctx*c,int w,int h,DWORD f,DWORD t){
  int stride=pix_stride(w,f,t,c->unpackAlign,c->unpackRowLen);
  return stride*(h+c->unpackSkipRows)+w*8+256; }
static void dl_copy_data(DCmd*dc,const void*data,int n){
  int i; const BYTE*s=(const BYTE*)data; BYTE*d;
  if(!dc||!data||n<=0)return;
  d=(BYTE*)HeapAlloc(GetProcessHeap(),0,(DWORD)n);
  if(!d)return;
  for(i=0;i<n;i++)d[i]=s[i];
  dc->data=d; }
static void raster_pos(float x,float y,float z,float w){
  DCmd*dc=dl_rec(DL_RASTERPOS); Ctx*c=g_cur; const float*m;
  float ex,ey,ez,ew,cx,cy,cz,cw;
  if(dc){dc->f[0]=x;dc->f[1]=y;dc->f[2]=z;dc->f[3]=w;}
  if(dl_skip())return;
  if(!c)return; ctx_size(c);
  m=c->mv;
  ex=m[0]*x+m[4]*y+m[8]*z+m[12]*w; ey=m[1]*x+m[5]*y+m[9]*z+m[13]*w;
  ez=m[2]*x+m[6]*y+m[10]*z+m[14]*w; ew=m[3]*x+m[7]*y+m[11]*z+m[15]*w;
  m=c->proj;
  cx=m[0]*ex+m[4]*ey+m[8]*ez+m[12]*ew; cy=m[1]*ex+m[5]*ey+m[9]*ez+m[13]*ew;
  cz=m[2]*ex+m[6]*ey+m[10]*ez+m[14]*ew; cw=m[3]*ex+m[7]*ey+m[11]*ez+m[15]*ew;
  if(cw==0||cx<-cw||cx>cw||cy<-cw||cy>cw||cz<-cw||cz>cw){
    c->rpValid=0; return; }
  cx/=cw; cy/=cw; cz/=cw;
  c->rpX=c->vx+(cx+1)*0.5f*c->vw;
  c->rpY=c->vy+(cy+1)*0.5f*c->vh;
  c->rpZ=c->depthNear+(c->depthFar-c->depthNear)*(cz+1)*0.5f;
  c->rpW=1.0f/cw; c->rpValid=1;
  c->rpR=c->vr;c->rpG=c->vg;c->rpB=c->vb;c->rpA=c->va; }
void WINAPI glRasterPos2f(float x,float y){ raster_pos(x,y,0,1); }
void WINAPI glRasterPos2i(int x,int y){ raster_pos((float)x,(float)y,0,1); }
void WINAPI glRasterPos2s(short x,short y){ raster_pos(x,y,0,1); }
void WINAPI glRasterPos2d(double x,double y){ raster_pos((float)x,(float)y,0,1); }
void WINAPI glRasterPos3f(float x,float y,float z){ raster_pos(x,y,z,1); }
void WINAPI glRasterPos3i(int x,int y,int z){
  raster_pos((float)x,(float)y,(float)z,1); }
void WINAPI glRasterPos3s(short x,short y,short z){ raster_pos(x,y,z,1); }
void WINAPI glRasterPos3d(double x,double y,double z){
  raster_pos((float)x,(float)y,(float)z,1); }
void WINAPI glRasterPos4f(float x,float y,float z,float w){
  raster_pos(x,y,z,w); }
void WINAPI glRasterPos4i(int x,int y,int z,int w){
  raster_pos((float)x,(float)y,(float)z,(float)w); }
void WINAPI glRasterPos4s(short x,short y,short z,short w){
  raster_pos(x,y,z,w); }
void WINAPI glRasterPos4d(double x,double y,double z,double w){
  raster_pos((float)x,(float)y,(float)z,(float)w); }
void WINAPI glRasterPos2fv(const float*v){ if(v)raster_pos(v[0],v[1],0,1); }
void WINAPI glRasterPos3fv(const float*v){ if(v)raster_pos(v[0],v[1],v[2],1); }
void WINAPI glRasterPos4fv(const float*v){
  if(v)raster_pos(v[0],v[1],v[2],v[3]); }
void WINAPI glRasterPos2iv(const int*v){
  if(v)raster_pos((float)v[0],(float)v[1],0,1); }
void WINAPI glRasterPos3iv(const int*v){
  if(v)raster_pos((float)v[0],(float)v[1],(float)v[2],1); }
void WINAPI glRasterPos4iv(const int*v){
  if(v)raster_pos((float)v[0],(float)v[1],(float)v[2],(float)v[3]); }
void WINAPI glRasterPos2dv(const double*v){
  if(v)raster_pos((float)v[0],(float)v[1],0,1); }
void WINAPI glRasterPos3dv(const double*v){
  if(v)raster_pos((float)v[0],(float)v[1],(float)v[2],1); }
void WINAPI glRasterPos4dv(const double*v){
  if(v)raster_pos((float)v[0],(float)v[1],(float)v[2],(float)v[3]); }
void WINAPI glPixelZoom(float x,float y){
  DCmd*dc=dl_rec(DL_PIXELZOOM);
  if(dc){dc->f[0]=x;dc->f[1]=y;}
  if(dl_skip())return;
  if(g_cur){g_cur->zoomX=x;g_cur->zoomY=y;} }
void WINAPI glDrawPixels(int w,int h,DWORD format,DWORD type,
                         const void*data){
  Ctx*c=g_cur; DCmd*dc=dl_rec(DL_DRAWPIXELS);
  int stride,bppB,xlo,xhi,ylo,yhi,dx,dy; const BYTE*base;
  if(dc){ dc->i[0]=w;dc->i[1]=h;dc->i[2]=(int)format;dc->i[3]=(int)type;
    if(c&&data)dl_copy_data(dc,data,pix_data_size(c,w,h,format,type)); }
  if(dl_skip())return;
  if(!c||!data||w<=0||h<=0||!c->rpValid)return;
  if(c->renderMode==0x1C02){ sel_hit(c,c->rpZ); return; }
  if(c->renderMode==0x1C01){ fb_raster(c,0x0705); return; }
  ctx_size(c); if(!c->fb)return;
  stride=pix_stride(w,format,type,c->unpackAlign,c->unpackRowLen);
  bppB=pix_bpp_bits(format,type)/8; if(bppB<1)bppB=1;
  base=(const BYTE*)data+c->unpackSkipRows*stride;
  pix_dest_range(c->rpX,w*c->zoomX,&xlo,&xhi);
  pix_dest_range(c->rpY,h*c->zoomY,&ylo,&yhi);
  for(dy=ylo;dy<=yhi;dy++){
    int j=(int)ffloor_((dy+0.5f-c->rpY)/c->zoomY);
    const BYTE*row;
    if(j<0||j>=h)continue;
    row=base+j*stride;
    for(dx=xlo;dx<=xhi;dx++){
      int i=(int)ffloor_((dx+0.5f-c->rpX)/c->zoomX);
      float rgba[4],idxv=0; const BYTE*p;
      if(i<0||i>=w)continue;
      if(type==0x1A00){ int bit=c->unpackSkipPix+i;
        int on=c->unpackLsb?(row[bit>>3]>>(bit&7))&1
                           :(row[bit>>3]>>(7-(bit&7)))&1;
        if(format==0x1901){ int v=(on<<c->trIndexShift)+c->trIndexOffset;
          if(c->mapStencil){ int m=c->mapSize[1];
            v=(int)c->mapS[v<0?0:(v>=m?m-1:v)]; }
          pix_write_stencil(c,dx,dy,v); }
        else { float g=on?1.0f:0.0f;
          rgba[0]=rgba[1]=rgba[2]=g; rgba[3]=1;
          if(format==0x1900&&c->mapColor){ int ix=on?1:0;
            rgba[0]=c->mapR[ix];rgba[1]=c->mapG[ix];
            rgba[2]=c->mapB[ix];rgba[3]=c->mapA[ix]; }
          pix_transfer(c,rgba);
          { float den=c->depthFar-c->depthNear;
            float zndc=den!=0?((c->rpZ-c->depthNear)/den)*2-1:0;
            plot(c,dx,c->h-1-dy,rgba[0],rgba[1],rgba[2],rgba[3],zndc,0); } }
        continue; }
      p=row+(c->unpackSkipPix+i)*bppB;
      pix_fetch(c,p,format,type,c->unpackSwap,rgba,&idxv);
      if(format==0x1902){
        pix_write_depth(c,dx,dy,idxv*c->trDepthScale+c->trDepthBias); }
      else if(format==0x1901){
        int v=((int)(idxv*255.0f+0.5f)<<c->trIndexShift)+c->trIndexOffset;
        if(c->mapStencil){ int m=c->mapSize[1];
          v=(int)c->mapS[v<0?0:(v>=m?m-1:v)]; }
        pix_write_stencil(c,dx,dy,v); }
      else { float den=c->depthFar-c->depthNear;
        float zndc=den!=0?((c->rpZ-c->depthNear)/den)*2-1:0;
        pix_transfer(c,rgba);
        plot(c,dx,c->h-1-dy,rgba[0],rgba[1],rgba[2],rgba[3],zndc,0); }
    } } }
void WINAPI glBitmap(int w,int h,float xorig,float yorig,
                     float xmove,float ymove,const BYTE*bitmap){
  Ctx*c=g_cur; DCmd*dc=dl_rec(DL_BITMAP);
  int stride,xlo,xhi,ylo,yhi,dx,dy; const BYTE*base; float ox,oy;
  if(dc){ dc->i[0]=w;dc->i[1]=h;
    dc->f[0]=xorig;dc->f[1]=yorig;dc->f[2]=xmove;dc->f[3]=ymove;
    if(c&&bitmap)dl_copy_data(dc,bitmap,
      pix_data_size(c,w,h,0x1900,0x1A00)); }
  if(dl_skip())return;
  if(!c||!c->rpValid)return;
  if(c->renderMode!=0x1C00){
    if(c->renderMode==0x1C02)sel_hit(c,c->rpZ);
    else fb_raster(c,0x0704);
    c->rpX+=xmove; c->rpY+=ymove; return; }
  ctx_size(c); if(!c->fb)return;
  ox=c->rpX-xorig; oy=c->rpY-yorig;
  if(bitmap&&w>0&&h>0){
    stride=pix_stride(w,0x1900,0x1A00,c->unpackAlign,c->unpackRowLen);
    base=bitmap+c->unpackSkipRows*stride;
    pix_dest_range(ox,w*c->zoomX,&xlo,&xhi);
    pix_dest_range(oy,h*c->zoomY,&ylo,&yhi);
    for(dy=ylo;dy<=yhi;dy++){
      int j=(int)ffloor_((dy+0.5f-oy)/c->zoomY);
      const BYTE*row; float den,zndc;
      if(j<0||j>=h)continue;
      row=base+j*stride;
      den=c->depthFar-c->depthNear;
      zndc=den!=0?((c->rpZ-c->depthNear)/den)*2-1:0;
      for(dx=xlo;dx<=xhi;dx++){
        int i=(int)ffloor_((dx+0.5f-ox)/c->zoomX); int bit,on;
        if(i<0||i>=w)continue;
        bit=c->unpackSkipPix+i;
        on=c->unpackLsb?(row[bit>>3]>>(bit&7))&1
                       :(row[bit>>3]>>(7-(bit&7)))&1;
        if(on)plot(c,dx,c->h-1-dy,c->rpR,c->rpG,c->rpB,c->rpA,zndc,0);
      } } }
  c->rpX+=xmove; c->rpY+=ymove; }
void WINAPI glCopyPixels(int x,int y,int w,int h,DWORD type){ fw_sync(g_cur);
  Ctx*c=g_cur; DCmd*dc=dl_rec(DL_COPYPIXELS);
  int xlo,xhi,ylo,yhi,dx,dy,k; DWORD*snap=NULL; float*dsnap=NULL;
  BYTE*ssnap=NULL;
  if(dc){ dc->i[0]=x;dc->i[1]=y;dc->i[2]=w;dc->i[3]=h; dc->f[0]=(float)(int)type; }
  if(dl_skip())return;
  if(!c||w<=0||h<=0||!c->rpValid)return;
  if(c->renderMode==0x1C02){ sel_hit(c,c->rpZ); return; }
  if(c->renderMode==0x1C01){ fb_raster(c,0x0706); return; }
  ctx_size(c); if(!c->fb)return;
  if(type==0x1801){ dsnap=(float*)HeapAlloc(GetProcessHeap(),0,
      (DWORD)w*h*4); if(!dsnap)return; }
  else if(type==0x1802){ ssnap=(BYTE*)HeapAlloc(GetProcessHeap(),0,
      (DWORD)w*h); if(!ssnap)return; }
  else { snap=(DWORD*)HeapAlloc(GetProcessHeap(),0,(DWORD)w*h*4);
    if(!snap)return; }
  for(k=0;k<w*h;k++){ int sx=x+(k%w), sy=y+(k/w);
    int in=sx>=0&&sy>=0&&sx<c->w&&sy<c->h;
    int idx=in?(c->h-1-sy)*c->w+sx:0;
    if(dsnap)dsnap[k]=(in&&c->zb)?c->zb[idx]:1.0f;
    else if(ssnap)ssnap[k]=(in&&c->sb)?c->sb[idx]:0;
    else snap[k]=in?c->fb[idx]:0xFF000000u; }
  pix_dest_range(c->rpX,w*c->zoomX,&xlo,&xhi);
  pix_dest_range(c->rpY,h*c->zoomY,&ylo,&yhi);
  for(dy=ylo;dy<=yhi;dy++){
    int j=(int)ffloor_((dy+0.5f-c->rpY)/c->zoomY);
    if(j<0||j>=h)continue;
    for(dx=xlo;dx<=xhi;dx++){
      int i=(int)ffloor_((dx+0.5f-c->rpX)/c->zoomX);
      if(i<0||i>=w)continue;
      if(dsnap)pix_write_depth(c,dx,dy,
        dsnap[j*w+i]*c->trDepthScale+c->trDepthBias);
      else if(ssnap){ int v=(ssnap[j*w+i]<<c->trIndexShift)
          +c->trIndexOffset;
        if(c->mapStencil){ int m=c->mapSize[1];
          v=(int)c->mapS[v<0?0:(v>=m?m-1:v)]; }
        pix_write_stencil(c,dx,dy,v); }
      else { DWORD px=snap[j*w+i]; float rgba[4];
        float den=c->depthFar-c->depthNear;
        float zndc=den!=0?((c->rpZ-c->depthNear)/den)*2-1:0;
        rgba[0]=((px>>16)&255)/255.0f; rgba[1]=((px>>8)&255)/255.0f;
        rgba[2]=(px&255)/255.0f; rgba[3]=((px>>24)&255)/255.0f;
        pix_transfer(c,rgba);
        plot(c,dx,c->h-1-dy,rgba[0],rgba[1],rgba[2],rgba[3],zndc,0); }
    } }
  if(snap)HeapFree(GetProcessHeap(),0,snap);
  if(dsnap)HeapFree(GetProcessHeap(),0,dsnap);
  if(ssnap)HeapFree(GetProcessHeap(),0,ssnap); }
static void pix_write_comp(BYTE*p,DWORD t,int swap,float v){
  DWORD u=0; int n=pix_tsize(t),k;
  switch(t){
    case 0x1400: { int s=(int)(fclamp01(v)*127.0f+0.5f);
      p[0]=(BYTE)s; return; }
    case 0x1401: p[0]=(BYTE)clamp255(v); return;
    case 0x1402: case 0x1407:
      u=(DWORD)(int)(fclamp01(v)*32767.0f+0.5f); break;
    case 0x1403: u=(DWORD)(fclamp01(v)*65535.0f+0.5f); break;
    case 0x1404: case 0x1409:
      u=(DWORD)(fclamp01(v)*2147483647.0f); break;
    case 0x1405: u=(DWORD)(fclamp01(v)*4294967295.0); break;
    case 0x1406: { float fv=v; u=*(DWORD*)&fv; break; }
    case 0x140A: { double d=v; DWORD*dp=(DWORD*)&d;
      if(swap){ DWORD t2=dp[0]; dp[0]=dp[1]; dp[1]=t2; }
      for(k=0;k<8;k++)p[k]=((BYTE*)&d)[k]; return; }
    case 0x1408: u=(DWORD)(fclamp01(v)*16777215.0f+0.5f); break;
    default: p[0]=(BYTE)clamp255(v); return; }
  for(k=0;k<n;k++)p[k]=(BYTE)((u>>(swap?(n-1-k)*8:k*8))&255); }
void WINAPI glReadPixels(int x,int y,int w,int h,DWORD format,
                         DWORD type,void*pixels){ fw_sync(g_cur);
  Ctx*c=g_cur; int stride,bppB,i,j;
  if(!c||!pixels||w<=0||h<=0)return;
  ctx_size(c); if(!c->fb)return;
  stride=pix_stride(w,format,type,c->packAlign,c->packRowLen);
  bppB=pix_bpp_bits(format,type)/8; if(bppB<1)bppB=1;
  for(j=0;j<h;j++){
    BYTE*row=(BYTE*)pixels+(c->packSkipRows+j)*stride;
    int sy=y+j;
    for(i=0;i<w;i++){
      int sx=x+i; int in=sx>=0&&sy>=0&&sx<c->w&&sy<c->h;
      int idx=in?(c->h-1-sy)*c->w+sx:0;
      BYTE*p=row+(c->packSkipPix+i)*bppB;
      float rgba[4]={0,0,0,1}; float v[4]={0,0,0,1}; int k,nc;
      if(format==0x1902){
        float d=(in&&c->zb)?c->zb[idx]:1.0f;
        pix_write_comp(p,type,c->packSwap,
          d*c->trDepthScale+c->trDepthBias);
        continue; }
      if(format==0x1901||format==0x1900){
        int sv=(format==0x1901)?((in&&c->sb)?c->sb[idx]:0):0;
        if(format==0x1900&&in){ DWORD px=c->fb[idx];
          sv=(int)(((px>>16)&255)*0.299f+((px>>8)&255)*0.587f
            +(px&255)*0.114f); }
        sv=(sv<<c->trIndexShift)+c->trIndexOffset;
        if(format==0x1901&&c->mapStencil){ int m=c->mapSize[1];
          sv=(int)c->mapS[sv<0?0:(sv>=m?m-1:sv)]; }
        if(type==0x1A00){ int bit=c->packSkipPix+i;
          if(sv){ if(c->packLsb)row[bit>>3]|=(BYTE)(1<<(bit&7));
            else row[bit>>3]|=(BYTE)(1<<(7-(bit&7))); }
          else { if(c->packLsb)row[bit>>3]&=(BYTE)~(1<<(bit&7));
            else row[bit>>3]&=(BYTE)~(1<<(7-(bit&7))); } }
        else pix_write_comp(p,type,c->packSwap,sv/255.0f);
        continue; }
      if(in){ DWORD px=c->fb[idx];
        rgba[0]=((px>>16)&255)/255.0f; rgba[1]=((px>>8)&255)/255.0f;
        rgba[2]=(px&255)/255.0f; rgba[3]=((px>>24)&255)/255.0f; }
      pix_transfer(c,rgba);
      switch(format){
        case 0x1903: v[0]=rgba[0]; break;
        case 0x1904: v[0]=rgba[1]; break;
        case 0x1905: v[0]=rgba[2]; break;
        case 0x1906: v[0]=rgba[3]; break;
        case 0x1909: v[0]=(rgba[0]+rgba[1]+rgba[2])/3.0f; break;
        case 0x190A: v[0]=(rgba[0]+rgba[1]+rgba[2])/3.0f;
          v[1]=rgba[3]; break;
        case 0x80E0: v[0]=rgba[2];v[1]=rgba[1];v[2]=rgba[0]; break;
        case 0x80E1: v[0]=rgba[2];v[1]=rgba[1];v[2]=rgba[0];
          v[3]=rgba[3]; break;
        default: v[0]=rgba[0];v[1]=rgba[1];v[2]=rgba[2];
          v[3]=rgba[3]; break; }
      if(type==0x8032||type==0x8362||type==0x8033||type==0x8034||
         type==0x8035||type==0x8036||type==0x8363||type==0x8364||
         type==0x8365||type==0x8366||type==0x8367||type==0x8368){
        DWORD u=0; int n=pix_tsize(type);
        float r=fclamp01(rgba[0]),g=fclamp01(rgba[1]);
        float b=fclamp01(rgba[2]),a=fclamp01(rgba[3]);
        switch(type){
          case 0x8032: u=((DWORD)(r*7+0.5f)<<5)|((DWORD)(g*7+0.5f)<<2)
            |(DWORD)(b*3+0.5f); break;
          case 0x8363: u=((DWORD)(r*31+0.5f)<<11)
            |((DWORD)(g*63+0.5f)<<5)|(DWORD)(b*31+0.5f); break;
          case 0x8033: u=((DWORD)(r*15+0.5f)<<12)
            |((DWORD)(g*15+0.5f)<<8)|((DWORD)(b*15+0.5f)<<4)
            |(DWORD)(a*15+0.5f); break;
          case 0x8034: u=((DWORD)(r*31+0.5f)<<11)
            |((DWORD)(g*31+0.5f)<<6)|((DWORD)(b*31+0.5f)<<1)
            |(a>=0.5f?1:0); break;
          case 0x8035: u=((DWORD)clamp255(r)<<24)
            |((DWORD)clamp255(g)<<16)|((DWORD)clamp255(b)<<8)
            |(DWORD)clamp255(a); break;
          case 0x8367: u=((DWORD)clamp255(a)<<24)
            |((DWORD)clamp255(b)<<16)|((DWORD)clamp255(g)<<8)
            |(DWORD)clamp255(r); break;
          default: u=((DWORD)clamp255(r)<<16)
            |((DWORD)clamp255(g)<<8)|(DWORD)clamp255(b); break; }
        for(k=0;k<n;k++)
          p[k]=(BYTE)((u>>(c->packSwap?(n-1-k)*8:k*8))&255);
        continue; }
      nc=pix_comps(format);
      for(k=0;k<nc;k++)
        pix_write_comp(p+k*pix_tsize(type),type,c->packSwap,v[k]);
    } } }
void WINAPI glPixelTransferf(DWORD pname,float v){
  DCmd*dc=dl_rec(DL_PIXELTRANSFERF); Ctx*c=g_cur;
  if(dc){dc->i[0]=(int)pname;dc->f[0]=v;}
  if(dl_skip())return;
  if(!c)return;
  switch(pname){
    case 0x0D14: c->trScale[0]=v; break;
    case 0x0D15: c->trBias[0]=v; break;
    case 0x0D18: c->trScale[1]=v; break;
    case 0x0D19: c->trBias[1]=v; break;
    case 0x0D1A: c->trScale[2]=v; break;
    case 0x0D1B: c->trBias[2]=v; break;
    case 0x0D1C: c->trScale[3]=v; break;
    case 0x0D1D: c->trBias[3]=v; break;
    case 0x0D1E: c->trDepthScale=v; break;
    case 0x0D1F: c->trDepthBias=v; break;
    case 0x0D12: c->trIndexShift=(int)v; break;
    case 0x0D13: c->trIndexOffset=(int)v; break;
    case 0x0D10: c->mapColor=v!=0; break;
    case 0x0D11: c->mapStencil=v!=0; break;
    default: break; } }
void WINAPI glPixelTransferi(DWORD pname,int v){
  DCmd*dc=dl_rec(DL_PIXELTRANSFERI);
  if(dc){dc->i[0]=(int)pname;dc->i[1]=v;}
  if(dl_skip())return;
  if(!g_cur)return;
  if(pname==0x0D12)g_cur->trIndexShift=v;
  else if(pname==0x0D13)g_cur->trIndexOffset=v;
  else if(pname==0x0D10)g_cur->mapColor=v!=0;
  else if(pname==0x0D11)g_cur->mapStencil=v!=0;
  else glPixelTransferf(pname,(float)v); }
static float* pix_map_table(Ctx*c,DWORD map,int*sizeIdx){
  switch(map){
    case 0x0C72: case 0x0C76: *sizeIdx=2; return c->mapR;
    case 0x0C73: case 0x0C77: *sizeIdx=3; return c->mapG;
    case 0x0C74: case 0x0C78: *sizeIdx=4; return c->mapB;
    case 0x0C75: case 0x0C79: *sizeIdx=5; return c->mapA;
    default: *sizeIdx=-1; return NULL; } }
void WINAPI glPixelMapfv(DWORD map,int size,const float*values){
  Ctx*c=g_cur; int si,i; float*tab;
  if(!c||!values||size<=0)return;
  if(size>256)size=256;
  if(map==0x0C70||map==0x0C71){
    DWORD*dt=(map==0x0C70)?c->mapI:c->mapS;
    c->mapSize[map==0x0C70?0:1]=size;
    for(i=0;i<size;i++)dt[i]=(DWORD)(values[i]+0.5f);
    return; }
  tab=pix_map_table(c,map,&si); if(!tab)return;
  c->mapSize[si]=size;
  for(i=0;i<size;i++)tab[i]=values[i]; }
void WINAPI glPixelMapuiv(DWORD map,int size,const DWORD*values){
  Ctx*c=g_cur; int si,i; float*tab;
  if(!c||!values||size<=0)return;
  if(size>256)size=256;
  if(map==0x0C70||map==0x0C71){
    DWORD*dt=(map==0x0C70)?c->mapI:c->mapS;
    c->mapSize[map==0x0C70?0:1]=size;
    for(i=0;i<size;i++)dt[i]=values[i];
    return; }
  tab=pix_map_table(c,map,&si); if(!tab)return;
  c->mapSize[si]=size;
  for(i=0;i<size;i++)tab[i]=(float)(values[i]/4294967295.0); }
void WINAPI glPixelMapusv(DWORD map,int size,const unsigned short*values){
  Ctx*c=g_cur; int si,i; float*tab;
  if(!c||!values||size<=0)return;
  if(size>256)size=256;
  if(map==0x0C70||map==0x0C71){
    DWORD*dt=(map==0x0C70)?c->mapI:c->mapS;
    c->mapSize[map==0x0C70?0:1]=size;
    for(i=0;i<size;i++)dt[i]=values[i];
    return; }
  tab=pix_map_table(c,map,&si); if(!tab)return;
  c->mapSize[si]=size;
  for(i=0;i<size;i++)tab[i]=values[i]/65535.0f; }
void WINAPI glGetPixelMapfv(DWORD map,float*values){
  Ctx*c=g_cur; int si,i,n; float*tab;
  if(!c||!values)return;
  if(map==0x0C70||map==0x0C71){
    DWORD*dt=(map==0x0C70)?c->mapI:c->mapS;
    n=c->mapSize[map==0x0C70?0:1];
    for(i=0;i<n;i++)values[i]=(float)dt[i];
    return; }
  tab=pix_map_table(c,map,&si); if(!tab)return;
  n=c->mapSize[si];
  for(i=0;i<n;i++)values[i]=tab[i]; }
void WINAPI glGetPixelMapuiv(DWORD map,DWORD*values){
  Ctx*c=g_cur; int si,i,n; float*tab;
  if(!c||!values)return;
  if(map==0x0C70||map==0x0C71){
    DWORD*dt=(map==0x0C70)?c->mapI:c->mapS;
    n=c->mapSize[map==0x0C70?0:1];
    for(i=0;i<n;i++)values[i]=dt[i];
    return; }
  tab=pix_map_table(c,map,&si); if(!tab)return;
  n=c->mapSize[si];
  for(i=0;i<n;i++)values[i]=(DWORD)(fclamp01(tab[i])*4294967295.0); }
void WINAPI glGetPixelMapusv(DWORD map,unsigned short*values){
  Ctx*c=g_cur; int si,i,n; float*tab;
  if(!c||!values)return;
  if(map==0x0C70||map==0x0C71){
    DWORD*dt=(map==0x0C70)?c->mapI:c->mapS;
    n=c->mapSize[map==0x0C70?0:1];
    for(i=0;i<n;i++)values[i]=(unsigned short)dt[i];
    return; }
  tab=pix_map_table(c,map,&si); if(!tab)return;
  n=c->mapSize[si];
  for(i=0;i<n;i++)values[i]=(unsigned short)(fclamp01(tab[i])*65535.0f+0.5f); }
void WINAPI glFlush(void){}
void WINAPI glFinish(void){}
DWORD WINAPI glGetError(void){ return 0; }

/* ---- GL 1.5 occlusion query ---- */
static int query_slot(Ctx*c,DWORD id,int create){
  int i,free_i=-1; if(!c||!id)return -1;
  for(i=0;i<64;i++){ if(c->queries[i].id==id)return i;
    if(!c->queries[i].id&&free_i<0)free_i=i; }
  if(create&&free_i>=0){ c->queries[free_i].id=id;
    c->queries[free_i].result=0; c->queries[free_i].avail=0;
    return free_i; }
  return -1; }
static DWORD query_next_id(Ctx*c){
  DWORD id=1; int i;
  for(i=0;i<64;i++) if(c->queries[i].id>=id)id=c->queries[i].id+1;
  return id; }
void WINAPI glGenQueries(int n,DWORD*ids){
  int i; if(!g_cur||!ids||n<0)return;
  for(i=0;i<n;i++){ ids[i]=query_next_id(g_cur);
    query_slot(g_cur,ids[i],1); } }
void WINAPI glDeleteQueries(int n,const DWORD*ids){
  int i,sl; if(!g_cur||!ids)return;
  for(i=0;i<n;i++){ sl=query_slot(g_cur,ids[i],0);
    if(sl>=0){ g_cur->queries[sl].id=0;
      if(g_cur->activeQuery==ids[i])g_cur->activeQuery=0; } } }
int WINAPI glIsQuery(DWORD id){
  return g_cur&&query_slot(g_cur,id,0)>=0; }
void WINAPI glBeginQuery(DWORD target,DWORD id){
  int sl; if(!g_cur||target!=0x8914||!id)return; /* SAMPLES_PASSED */
  if(g_cur->activeQuery)return; /* one active per target */
  sl=query_slot(g_cur,id,1); if(sl<0)return;
  g_cur->queries[sl].result=0; g_cur->queries[sl].avail=0;
  g_cur->activeQuery=id; g_cur->querySamples=0; }
void WINAPI glEndQuery(DWORD target){
  int sl; if(!g_cur||target!=0x8914||!g_cur->activeQuery)return;
  sl=query_slot(g_cur,g_cur->activeQuery,0);
  if(sl>=0){ g_cur->queries[sl].result=g_cur->querySamples;
    g_cur->queries[sl].avail=1; }
  g_cur->activeQuery=0; }
void WINAPI glGetQueryiv(DWORD target,DWORD pname,int*params){
  if(!params||target!=0x8914)return;
  if(pname==0x8864)*params=32;            /* QUERY_COUNTER_BITS */
  else if(pname==0x8865)*params=g_cur?(int)g_cur->activeQuery:0;
  else *params=0; }
void WINAPI glGetQueryObjectiv(DWORD id,DWORD pname,int*params){
  int sl; if(!params)return;
  sl=g_cur?query_slot(g_cur,id,0):-1;
  if(pname==0x8866)*params=sl>=0?(int)g_cur->queries[sl].result:0;
  else if(pname==0x8867)*params=sl>=0?g_cur->queries[sl].avail:0;
  else *params=0; }
void WINAPI glGetQueryObjectuiv(DWORD id,DWORD pname,DWORD*params){
  int v=0; if(!params)return;
  glGetQueryObjectiv(id,pname,&v); *params=(DWORD)v; }

const char* WINAPI glGetString(DWORD name){
  if(name==0x1F00)return "Muse";
  if(name==0x1F01)return "Wine-on-wasm software GL";
  if(name==0x1F02)return "1.5";
  if(name==0x1F03)return "GL_ARB_texture_compression "
    "GL_EXT_texture_compression_s3tc GL_ARB_depth_texture "
    "GL_ARB_shadow GL_EXT_texture_lod_bias "
    "GL_ARB_vertex_buffer_object GL_ARB_occlusion_query "
    "GL_SGIS_generate_mipmap";
  return "";
}
void WINAPI glEnable(DWORD c){ DCmd*dc=dl_rec(DL_ENABLE); if(dc)dc->i[0]=(int)c; if(dl_skip())return; if(!g_cur)return; if(c==0x0B71)g_cur->depthTest=1; else if(c==0x0DE1){ if(g_cur->activeTex==0)g_cur->tex2d=1; else g_cur->utex2d[g_cur->activeTex-1]=1; } else if(c==0x806F){ if(g_cur->activeTex==0)g_cur->tex3d=1; else g_cur->utex3d[g_cur->activeTex-1]=1; } else if(c==0x8513){ if(g_cur->activeTex==0)g_cur->texCube=1; else g_cur->utexCube[g_cur->activeTex-1]=1; } else if(c==0x0BE2)g_cur->blend=1; else if(c==0x0BC0)g_cur->alphaTest=1; else if(c==0x0B90)g_cur->stencilTest=1; else if(c==0x0C11)g_cur->scissorTest=1; else if(c==0x0B60)g_cur->fog=1; else if(c==0x0B50)g_cur->lighting=1; else if(c==0x0BA1)g_cur->normalizeN=1; else if(c==0x0B57)g_cur->colorMat=1; else if(c==0x0B44)g_cur->cullTest=1; else if(c==0x0B24)g_cur->lineStippleOn=1;
else if(c==0x0B42)g_cur->polyStippleOn=1; else if(c==0x0BF2)g_cur->logicOpOn=1;
else if(c==0x8037)g_cur->polyOffFill=1; else if(c==0x2A02)g_cur->polyOffLine=1;
else if(c==0x2A01)g_cur->polyOffPoint=1; else if(c==0x0D10)g_cur->mapColor=1; else if(c==0x0D11)g_cur->mapStencil=1; else if(c>=0x0C60&&c<=0x0C63)g_cur->texGenOn[c-0x0C60]=1; else if(eval_set_cap(g_cur,c,1)){} else if(c>=0x4000&&c<0x4008)g_cur->lights[c-0x4000].on=1; }
void WINAPI glDisable(DWORD c){ DCmd*dc=dl_rec(DL_DISABLE); if(dc)dc->i[0]=(int)c; if(dl_skip())return; if(!g_cur)return; if(c==0x0B71)g_cur->depthTest=0; else if(c==0x0DE1){ if(g_cur->activeTex==0)g_cur->tex2d=0; else g_cur->utex2d[g_cur->activeTex-1]=0; } else if(c==0x806F){ if(g_cur->activeTex==0)g_cur->tex3d=0; else g_cur->utex3d[g_cur->activeTex-1]=0; } else if(c==0x8513){ if(g_cur->activeTex==0)g_cur->texCube=0; else g_cur->utexCube[g_cur->activeTex-1]=0; } else if(c==0x0BE2)g_cur->blend=0; else if(c==0x0BC0)g_cur->alphaTest=0; else if(c==0x0B90)g_cur->stencilTest=0; else if(c==0x0C11)g_cur->scissorTest=0; else if(c==0x0B60)g_cur->fog=0; else if(c==0x0B50)g_cur->lighting=0; else if(c==0x0BA1)g_cur->normalizeN=0; else if(c==0x0B57)g_cur->colorMat=0; else if(c==0x0B44)g_cur->cullTest=0; else if(c==0x0B24)g_cur->lineStippleOn=0;
else if(c==0x0B42)g_cur->polyStippleOn=0; else if(c==0x0BF2)g_cur->logicOpOn=0;
else if(c==0x8037)g_cur->polyOffFill=0; else if(c==0x2A02)g_cur->polyOffLine=0;
else if(c==0x2A01)g_cur->polyOffPoint=0; else if(c==0x0D10)g_cur->mapColor=0; else if(c==0x0D11)g_cur->mapStencil=0; else if(c>=0x0C60&&c<=0x0C63)g_cur->texGenOn[c-0x0C60]=0; else if(eval_set_cap(g_cur,c,0)){} else if(c>=0x4000&&c<0x4008)g_cur->lights[c-0x4000].on=0; }
int WINAPI glIsEnabled(DWORD c){ if(!g_cur)return 0; if(c==0x0B71)return g_cur->depthTest; if(c==0x0DE1)return g_cur->activeTex==0?g_cur->tex2d:g_cur->utex2d[g_cur->activeTex-1]; if(c==0x806F)return g_cur->activeTex==0?g_cur->tex3d:g_cur->utex3d[g_cur->activeTex-1]; if(c==0x8513)return g_cur->activeTex==0?g_cur->texCube:g_cur->utexCube[g_cur->activeTex-1]; if(c==0x0BE2)return g_cur->blend; if(c==0x0BC0)return g_cur->alphaTest; if(c==0x0B90)return g_cur->stencilTest; if(c==0x0C11)return g_cur->scissorTest; if(c==0x0B60)return g_cur->fog; if(c==0x0B50)return g_cur->lighting; if(c==0x0BA1)return g_cur->normalizeN; if(c==0x0B57)return g_cur->colorMat; if(c==0x0B44)return g_cur->cullTest; if(c==0x0B24)return g_cur->lineStippleOn;
if(c==0x0B42)return g_cur->polyStippleOn; if(c==0x0BF2)return g_cur->logicOpOn;
if(c==0x8037)return g_cur->polyOffFill; if(c==0x2A02)return g_cur->polyOffLine;
if(c==0x2A01)return g_cur->polyOffPoint; if(c==0x0D10)return g_cur->mapColor; if(c==0x0D11)return g_cur->mapStencil; if(c>=0x4000&&c<0x4008)return g_cur->lights[c-0x4000].on; if(c>=0x0C60&&c<=0x0C63)return g_cur->texGenOn[c-0x0C60]; { int e=eval_cap_get(g_cur,c); if(e>=0)return e; } return 0; }
void WINAPI glMatrixMode(DWORD m){ DCmd*dc=dl_rec(DL_MATRIXMODE); if(dc)dc->i[0]=(int)m; if(dl_skip())return; if(g_cur)g_cur->mmode=(int)m; }
void WINAPI glLoadIdentity(void){ DCmd*dc=dl_rec(DL_LOADIDENT); (void)dc; if(dl_skip())return; if(g_cur)mat_ident(cur_mat(g_cur)); }
void WINAPI glLoadMatrixf(const float*m){ DCmd*dc=m?dl_rec(DL_LOADMAT):NULL; int i; if(dc)for(i=0;i<16;i++)dc->f[i]=m[i]; if(dl_skip())return; if(g_cur&&m)mat_copy(cur_mat(g_cur),m); }
void WINAPI glMultMatrixf(const float*m){ DCmd*dc=m?dl_rec(DL_MULTMAT):NULL; int i; if(dc)for(i=0;i<16;i++)dc->f[i]=m[i]; if(dl_skip())return; if(g_cur&&m)mat_post(g_cur,m); }
void WINAPI glPushMatrix(void){
  Ctx*c=g_cur; DCmd*dc=dl_rec(DL_PUSHMAT); (void)dc;
  if(dl_skip())return; if(!c)return;
  if(c->mmode==0x1701){ if(c->projTop<8)mat_copy(c->projStack[c->projTop++],c->proj); }
  else if(c->mmode!=0x1702){ if(c->mvTop<32)mat_copy(c->mvStack[c->mvTop++],c->mv); }
}
void WINAPI glPopMatrix(void){
  Ctx*c=g_cur; DCmd*dc=dl_rec(DL_POPMAT); (void)dc;
  if(dl_skip())return; if(!c)return;
  if(c->mmode==0x1701){ if(c->projTop>0)mat_copy(c->proj,c->projStack[--c->projTop]); }
  else if(c->mmode!=0x1702){ if(c->mvTop>0)mat_copy(c->mv,c->mvStack[--c->mvTop]); }
}
void WINAPI glOrtho(double l,double r,double b,double t,double n,double f){
  float m[16]; DCmd*dc=dl_rec(DL_ORTHO);
  if(dc){dc->f[0]=(float)l;dc->f[1]=(float)r;dc->f[2]=(float)b;dc->f[3]=(float)t;dc->f[4]=(float)n;dc->f[5]=(float)f;}
  if(dl_skip())return; if(!g_cur)return; mat_ident(m);
  m[0]=(float)(2.0/(r-l)); m[5]=(float)(2.0/(t-b)); m[10]=(float)(-2.0/(f-n));
  m[12]=(float)(-(r+l)/(r-l)); m[13]=(float)(-(t+b)/(t-b)); m[14]=(float)(-(f+n)/(f-n));
  mat_post(g_cur,m);
}
void WINAPI glFrustum(double l,double r,double b,double t,double n,double f){
  float m[16]; DCmd*dc=dl_rec(DL_FRUSTUM);
  if(dc){dc->f[0]=(float)l;dc->f[1]=(float)r;dc->f[2]=(float)b;dc->f[3]=(float)t;dc->f[4]=(float)n;dc->f[5]=(float)f;}
  if(dl_skip())return; if(!g_cur)return; mat_ident(m);
  m[0]=(float)(2*n/(r-l)); m[5]=(float)(2*n/(t-b));
  m[8]=(float)((r+l)/(r-l)); m[9]=(float)((t+b)/(t-b));
  m[10]=(float)(-(f+n)/(f-n)); m[11]=-1; m[14]=(float)(-2*f*n/(f-n)); m[15]=0;
  mat_post(g_cur,m);
}
void WINAPI glTranslatef(float x,float y,float z){
  float m[16]; DCmd*dc=dl_rec(DL_TRANSLATE);
  if(dc){dc->f[0]=x;dc->f[1]=y;dc->f[2]=z;}
  if(dl_skip())return; if(!g_cur)return; mat_ident(m); m[12]=x;m[13]=y;m[14]=z; mat_post(g_cur,m);
}
void WINAPI glTranslated(double x,double y,double z){ glTranslatef((float)x,(float)y,(float)z); }
void WINAPI glScalef(float x,float y,float z){
  float m[16]; DCmd*dc=dl_rec(DL_SCALE);
  if(dc){dc->f[0]=x;dc->f[1]=y;dc->f[2]=z;}
  if(dl_skip())return; if(!g_cur)return; mat_ident(m); m[0]=x;m[5]=y;m[10]=z; mat_post(g_cur,m);
}
void WINAPI glScaled(double x,double y,double z){ glScalef((float)x,(float)y,(float)z); }
void WINAPI glRotatef(float deg,float x,float y,float z){
  float m[16]; float len,cs,sn,t; DCmd*dc=dl_rec(DL_ROTATE);
  if(dc){dc->f[0]=deg;dc->f[1]=x;dc->f[2]=y;dc->f[3]=z;}
  if(dl_skip())return; if(!g_cur)return;
  len=fsqrt_(x*x+y*y+z*z); if(len==0)return; x/=len;y/=len;z/=len;
  cs=fcos_(deg*3.14159265358979f/180.0f); sn=fsin_(deg*3.14159265358979f/180.0f); t=1-cs;
  mat_ident(m);
  m[0]=t*x*x+cs;     m[1]=t*x*y+sn*z;   m[2]=t*x*z-sn*y;
  m[4]=t*x*y-sn*z;   m[5]=t*y*y+cs;     m[6]=t*y*z+sn*x;
  m[8]=t*x*z+sn*y;   m[9]=t*y*z-sn*x;   m[10]=t*z*z+cs;
  mat_post(g_cur,m);
}
void WINAPI glRotated(double a,double x,double y,double z){ glRotatef((float)a,(float)x,(float)y,(float)z); }
void WINAPI glDepthFunc(DWORD f){ DCmd*dc=dl_rec(DL_DEPTHFUNC); if(dc)dc->i[0]=(int)f; if(dl_skip())return; if(g_cur)g_cur->depthFunc=(int)f; }
void WINAPI glDepthRange(double n,double f){ DCmd*dc=dl_rec(DL_DEPTHRANGE); if(dc){dc->f[0]=(float)n;dc->f[1]=(float)f;} if(dl_skip())return; if(g_cur){ g_cur->depthNear=(float)n; g_cur->depthFar=(float)f; } }
void WINAPI glBlendFunc(DWORD s,DWORD d){ DCmd*dc=dl_rec(DL_BLENDFUNC); if(dc){dc->i[0]=(int)s;dc->i[1]=(int)d;} if(dl_skip())return; if(g_cur){g_cur->blendSrc=(int)s;g_cur->blendDst=(int)d;g_cur->blendSrcA=(int)s;g_cur->blendDstA=(int)d;} }
void WINAPI glBlendColor(float r,float g,float b,float a){ DCmd*dc=dl_rec(DL_BLENDCOLOR); if(dc){dc->f[0]=r;dc->f[1]=g;dc->f[2]=b;dc->f[3]=a;} if(dl_skip())return; if(g_cur){ float v[4]; int i; v[0]=r;v[1]=g;v[2]=b;v[3]=a; for(i=0;i<4;i++)g_cur->blendColor[i]=v[i]<0?0:(v[i]>1?1:v[i]); } }
void WINAPI glBlendEquation(DWORD m){ DCmd*dc=dl_rec(DL_BLENDEQ); if(dc)dc->i[0]=(int)m; if(dl_skip())return; if(g_cur&&(m==0x8006||m==0x8007||m==0x8008||m==0x800A||m==0x800B))g_cur->blendEq=(int)m; }
void WINAPI glAlphaFunc(DWORD f,float ref){ DCmd*dc=dl_rec(DL_ALPHAFUNC); if(dc){dc->i[0]=(int)f;dc->f[0]=ref;} if(dl_skip())return; if(g_cur){g_cur->alphaFunc=(int)f;g_cur->alphaRef=ref<0?0:(ref>1?1:ref);} }
void WINAPI glShadeModel(DWORD m){ DCmd*dc=dl_rec(DL_SHADEMODEL);
  if(dc)dc->i[0]=(int)m; if(dl_skip())return;
  if(g_cur&&(m==0x1D00||m==0x1D01))g_cur->shadeModel=(int)m; }
/* ---- rasterization state (GL 1.1): polygon mode/culling, line and
   point size, stipples, logic op, polygon offset, edge flag, rect.
   Facing from NDC signed area vs frontFace; polygon-mode LINE honors
   per-vertex edge flags; stipple/logic-op apply in plot(). ---- */
void WINAPI glPolygonMode(DWORD face,DWORD mode){
  DCmd*dc=dl_rec(DL_POLYMODE);
  if(dc){dc->i[0]=(int)face;dc->i[1]=(int)mode;}
  if(dl_skip())return; if(!g_cur)return;
  if(mode!=0x1B00&&mode!=0x1B01&&mode!=0x1B02)return;
  if(face==0x0404||face==0x0408)g_cur->polyModeFront=(int)mode;
  if(face==0x0405||face==0x0408)g_cur->polyModeBack=(int)mode; }
void WINAPI glCullFace(DWORD mode){ DCmd*dc=dl_rec(DL_CULLFACE);
  if(dc)dc->i[0]=(int)mode; if(dl_skip())return;
  if(g_cur&&(mode==0x0404||mode==0x0405||mode==0x0408))
    g_cur->cullFaceMode=(int)mode; }
void WINAPI glFrontFace(DWORD mode){ DCmd*dc=dl_rec(DL_FRONTFACE);
  if(dc)dc->i[0]=(int)mode; if(dl_skip())return;
  if(g_cur&&(mode==0x0900||mode==0x0901))g_cur->frontFace=(int)mode; }
void WINAPI glLineWidth(float w){ DCmd*dc=dl_rec(DL_LINEWIDTH);
  if(dc)dc->f[0]=w; if(dl_skip())return;
  if(g_cur&&w>0)g_cur->lineWidth=w; }
void WINAPI glPointSize(float s){ DCmd*dc=dl_rec(DL_POINTSIZE);
  if(dc)dc->f[0]=s; if(dl_skip())return;
  if(g_cur&&s>0)g_cur->pointSize=s; }
void WINAPI glLineStipple(int factor,unsigned short pattern){
  DCmd*dc=dl_rec(DL_LINESTIPPLE);
  if(dc){dc->i[0]=factor;dc->i[1]=pattern;}
  if(dl_skip())return; if(!g_cur)return;
  g_cur->stippleFactor=factor<1?1:(factor>256?256:factor);
  g_cur->stipplePattern=pattern; }
void WINAPI glPolygonOffset(float factor,float units){
  DCmd*dc=dl_rec(DL_POLYOFFSET);
  if(dc){dc->f[0]=factor;dc->f[1]=units;}
  if(dl_skip())return; if(!g_cur)return;
  g_cur->polyOffFactor=factor; g_cur->polyOffUnits=units; }
void WINAPI glEdgeFlag(BYTE flag){ DCmd*dc=dl_rec(DL_EDGEFLAG);
  if(dc)dc->i[0]=flag; if(dl_skip())return;
  if(g_cur)g_cur->edgeFlag=flag?1:0; }
void WINAPI glEdgeFlagv(const BYTE* flag){ if(flag)glEdgeFlag(flag[0]); }
void WINAPI glLogicOp(DWORD op){ DCmd*dc=dl_rec(DL_LOGICOP);
  if(dc)dc->i[0]=(int)op; if(dl_skip())return;
  if(g_cur&&op>=0x1500&&op<=0x150F)g_cur->logicOp=(int)op; }
void WINAPI glIndexMask(DWORD mask){ DCmd*dc=dl_rec(DL_INDEXMASK);
  if(dc)dc->i[0]=(int)mask; if(dl_skip())return;
  if(g_cur)g_cur->indexMask=mask; }
void WINAPI glPolygonStipple(const BYTE* mask){
  Ctx*c=g_cur; int row,stride; DCmd*dc;
  if(!mask)return;
  dc=dl_rec(DL_POLYSTIPPLE);
  if(dc){ dc->data=HeapAlloc(GetProcessHeap(),8,128);
    if(dc->data){ int i; BYTE*d=(BYTE*)dc->data;
      for(i=0;i<128;i++)d[i]=mask[i]; } }
  if(dl_skip())return; if(!c)return;
  stride=4; if(c->unpackRowLen>0)stride=(c->unpackRowLen+7)/8;
  if(c->unpackAlign>1)stride=((stride+c->unpackAlign-1)/
    c->unpackAlign)*c->unpackAlign;
  for(row=0;row<32;row++){ int i;
    const BYTE*s=mask+(row+c->unpackSkipRows)*stride;
    for(i=0;i<4;i++)c->polyStipple[row*4+i]=s[i]; } }
void WINAPI glGetPolygonStipple(BYTE* mask){
  Ctx*c=g_cur; int row,stride;
  if(!mask||!c)return;
  stride=4; if(c->packRowLen>0)stride=(c->packRowLen+7)/8;
  if(c->packAlign>1)stride=((stride+c->packAlign-1)/
    c->packAlign)*c->packAlign;
  for(row=0;row<32;row++){ int i;
    BYTE*d=mask+(row+c->packSkipRows)*stride;
    for(i=0;i<4;i++)d[i]=c->polyStipple[row*4+i]; } }
void WINAPI glRectf(float x1,float y1,float x2,float y2){
  Ctx*c=g_cur; DCmd*dc=dl_rec(DL_RECT);
  if(dc){dc->f[0]=x1;dc->f[1]=y1;dc->f[2]=x2;dc->f[3]=y2;}
  if(dl_skip())return; if(!c)return;
  if(dl_recording(c))c->replaying++;
  glBegin(7); vert(x1,y1,0); vert(x2,y1,0);
  vert(x2,y2,0); vert(x1,y2,0); glEnd();
  if(dl_recording(c))c->replaying--; }
void WINAPI glRecti(int x1,int y1,int x2,int y2){
  glRectf((float)x1,(float)y1,(float)x2,(float)y2); }
void WINAPI glRects(short x1,short y1,short x2,short y2){
  glRectf(x1,y1,x2,y2); }
void WINAPI glRectd(double x1,double y1,double x2,double y2){
  glRectf((float)x1,(float)y1,(float)x2,(float)y2); }
void WINAPI glRectfv(const float* a,const float* b){
  if(a&&b)glRectf(a[0],a[1],b[0],b[1]); }
void WINAPI glRectiv(const int* a,const int* b){
  if(a&&b)glRectf((float)a[0],(float)a[1],(float)b[0],(float)b[1]); }
void WINAPI glRectsv(const short* a,const short* b){
  if(a&&b)glRectf(a[0],a[1],b[0],b[1]); }
void WINAPI glRectdv(const double* a,const double* b){
  if(a&&b)glRectf((float)a[0],(float)a[1],(float)b[0],(float)b[1]); }
void WINAPI glLightfv(DWORD light,DWORD p,const float*v){
  Light*L; int i; DCmd*dc=v?dl_rec(DL_LIGHTFV):NULL;
  if(dc){ int n=(p>=0x1205)?1:(p==0x1204?3:4);
    dc->i[0]=(int)light; dc->i[1]=(int)p;
    for(i=0;i<n;i++)dc->f[i]=v[i]; }
  if(dl_skip())return;
  if(!g_cur||!v||light<0x4000||light>=0x4008)return;
  L=&g_cur->lights[light-0x4000];
  if(p==0x1200){ for(i=0;i<4;i++)L->amb[i]=v[i]; }
  else if(p==0x1201){ for(i=0;i<4;i++)L->dif[i]=v[i]; }
  else if(p==0x1202){ for(i=0;i<4;i++)L->spec[i]=v[i]; }
  else if(p==0x1203){ const float*m=g_cur->mv; /* eye space at call time */
    L->pos[0]=m[0]*v[0]+m[4]*v[1]+m[8]*v[2]+m[12]*v[3];
    L->pos[1]=m[1]*v[0]+m[5]*v[1]+m[9]*v[2]+m[13]*v[3];
    L->pos[2]=m[2]*v[0]+m[6]*v[1]+m[10]*v[2]+m[14]*v[3];
    L->pos[3]=m[3]*v[0]+m[7]*v[1]+m[11]*v[2]+m[15]*v[3]; }
  else if(p==0x1204){ const float*m=g_cur->mv;
    L->spotDir[0]=m[0]*v[0]+m[4]*v[1]+m[8]*v[2];
    L->spotDir[1]=m[1]*v[0]+m[5]*v[1]+m[9]*v[2];
    L->spotDir[2]=m[2]*v[0]+m[6]*v[1]+m[10]*v[2]; }
  else if(p==0x1205)L->spotExp=v[0];
  else if(p==0x1206)L->spotCut=v[0];
  else if(p==0x1207)L->attC=v[0];
  else if(p==0x1208)L->attL=v[0];
  else if(p==0x1209)L->attQ=v[0];
}
void WINAPI glLightf(DWORD light,DWORD p,float v){ glLightfv(light,p,&v); }
void WINAPI glLighti(DWORD light,DWORD p,int v){ float f=(float)v; glLightfv(light,p,&f); }
void WINAPI glLightModelfv(DWORD p,const float*v){ int i;
  DCmd*dc=v?dl_rec(DL_LIGHTMODELFV):NULL;
  if(dc){ int n=(p==0x0B53)?4:1; dc->i[0]=(int)p;
    for(i=0;i<n;i++)dc->f[i]=v[i]; }
  if(dl_skip())return; if(!g_cur||!v)return;
  if(p==0x0B53){ for(i=0;i<4;i++)g_cur->lmAmb[i]=v[i]; }
  else if(p==0x0B51)g_cur->localViewer=(v[0]!=0); }
void WINAPI glLightModelf(DWORD p,float v){ glLightModelfv(p,&v); }
void WINAPI glMaterialfv(DWORD face,DWORD p,const float*v){
  int i; DCmd*dc=v?dl_rec(DL_MATERIALFV):NULL;
  if(dc){ int n=(p==0x1601)?1:4;
    dc->i[0]=(int)face; dc->i[1]=(int)p;
    for(i=0;i<n;i++)dc->f[i]=v[i]; }
  if(dl_skip())return; (void)face; if(!g_cur||!v)return;
  if(p==0x1200){ for(i=0;i<4;i++)g_cur->mAmb[i]=v[i]; }
  else if(p==0x1201){ for(i=0;i<4;i++)g_cur->mDif[i]=v[i]; }
  else if(p==0x1602){ for(i=0;i<4;i++){ g_cur->mAmb[i]=v[i]; g_cur->mDif[i]=v[i]; } }
  else if(p==0x1202){ for(i=0;i<4;i++)g_cur->mSpec[i]=v[i]; }
  else if(p==0x1600){ for(i=0;i<4;i++)g_cur->mEmi[i]=v[i]; }
  else if(p==0x1601)g_cur->mShine=v[0];
}
void WINAPI glMaterialf(DWORD face,DWORD p,float v){ glMaterialfv(face,p,&v); }
void WINAPI glColorMaterial(DWORD face,DWORD mode){ DCmd*dc=dl_rec(DL_COLORMAT); if(dc){dc->i[0]=(int)face;dc->i[1]=(int)mode;} }
void WINAPI glHint(DWORD a,DWORD b){(void)a;(void)b;}
void WINAPI glPixelStorei(DWORD pname,int v){
  DCmd*dc=dl_rec(DL_PIXELSTORE); Ctx*c=g_cur;
  if(dc){dc->i[0]=(int)pname;dc->i[1]=v;}
  if(dl_skip())return;
  if(!c)return;
  switch(pname){
    case 0x0CF0: c->unpackSwap=v!=0; break;
    case 0x0CF1: c->unpackLsb=v!=0; break;
    case 0x0CF2: c->unpackRowLen=v<0?0:v; break;
    case 0x0CF3: c->unpackSkipRows=v<0?0:v; break;
    case 0x0CF4: c->unpackSkipPix=v<0?0:v; break;
    case 0x0CF5: c->unpackAlign=(v==1||v==2||v==4||v==8)?v:4; break;
    case 0x806E: c->unpackImgH=v<0?0:v; break;
    case 0x806D: c->unpackSkipImg=v<0?0:v; break;
    case 0x0D00: c->packSwap=v!=0; break;
    case 0x0D01: c->packLsb=v!=0; break;
    case 0x0D02: c->packRowLen=v<0?0:v; break;
    case 0x0D03: c->packSkipRows=v<0?0:v; break;
    case 0x0D04: c->packSkipPix=v<0?0:v; break;
    case 0x0D05: c->packAlign=(v==1||v==2||v==4||v==8)?v:4; break;
    default: break; } }
void WINAPI glPixelStoref(DWORD pname,float v){
  glPixelStorei(pname,(int)v); }
void WINAPI glReadBuffer(DWORD m){(void)m;}
void WINAPI glDrawBuffer(DWORD m){(void)m;}
void WINAPI glScissor(int x,int y,int w,int h){ DCmd*dc=dl_rec(DL_SCISSOR); if(dc){dc->i[0]=x;dc->i[1]=y;dc->i[2]=w;dc->i[3]=h;} if(dl_skip())return; if(g_cur){g_cur->scx=x;g_cur->scy=y;g_cur->scw=w;g_cur->sch=h;} }
void WINAPI glStencilFunc(DWORD f,int ref,DWORD mask){ DCmd*dc=dl_rec(DL_STENCILFUNC); if(dc){dc->i[0]=(int)f;dc->i[1]=ref;dc->i[2]=(int)mask;} if(dl_skip())return; if(g_cur){g_cur->stencilFunc=(int)f;g_cur->stencilRef=ref;g_cur->stencilMask=mask;} }
void WINAPI glStencilOp(DWORD sf,DWORD df,DWORD dp){ DCmd*dc=dl_rec(DL_STENCILOP); if(dc){dc->i[0]=(int)sf;dc->i[1]=(int)df;dc->i[2]=(int)dp;} if(dl_skip())return; if(g_cur){g_cur->stencilOpSFail=(int)sf;g_cur->stencilOpDFail=(int)df;g_cur->stencilOpDPass=(int)dp;} }
void WINAPI glStencilMask(DWORD m){ DCmd*dc=dl_rec(DL_STENCILMASK); if(dc)dc->i[0]=(int)m; if(dl_skip())return; if(g_cur)g_cur->stencilWriteMask=m; }
void WINAPI glClearStencil(int s){ DCmd*dc=dl_rec(DL_CLEARSTENCIL); if(dc)dc->i[0]=s; if(dl_skip())return; if(g_cur)g_cur->clearStencil=s; }
void WINAPI glFogf(DWORD p,float v){ DCmd*dc=dl_rec(DL_FOGF);
  if(dc){dc->i[0]=(int)p;dc->f[0]=v;} if(dl_skip())return;
  if(!g_cur)return;
  if(p==0x8450)g_cur->fogCoordSrc=(int)v;
  else if(p==0x0B65)g_cur->fogMode=(int)v; else if(p==0x0B62)g_cur->fogDensity=v;
  else if(p==0x0B63)g_cur->fogStart=v; else if(p==0x0B64)g_cur->fogEnd=v; }
void WINAPI glFogi(DWORD p,int v){ glFogf(p,(float)v); }
void WINAPI glFogfv(DWORD p,const float*v){ int i;
  DCmd*dc=v?dl_rec(DL_FOGFV):NULL;
  if(dc){ int n=(p==0x0B66)?4:1; dc->i[0]=(int)p;
    for(i=0;i<n;i++)dc->f[i]=v[i]; }
  if(dl_skip())return; if(!g_cur||!v)return;
  if(p==0x0B66){ for(i=0;i<4;i++)g_cur->fogColor[i]=v[i]; }
  else { float fv=v[0];
    if(p==0x0B65)g_cur->fogMode=(int)fv;
    else if(p==0x0B62)g_cur->fogDensity=fv;
    else if(p==0x0B63)g_cur->fogStart=fv;
    else if(p==0x0B64)g_cur->fogEnd=fv; } }
void WINAPI glFogiv(DWORD p,const int*v){ float fv[4]; int i,n;
  if(!v)return; n=(p==0x0B66)?4:1;
  for(i=0;i<n;i++)fv[i]=(float)v[i];
  glFogfv(p,fv); }
void WINAPI glClearDepth(double d){ DCmd*dc=dl_rec(DL_CLEARDEPTH); if(dc)dc->f[0]=(float)d; if(dl_skip())return; if(g_cur)g_cur->clearDepth=d<0?0:(d>1?1:(float)d); }
void WINAPI glDepthMask(BYTE m){ DCmd*dc=dl_rec(DL_DEPTHMASK); if(dc)dc->i[0]=m; if(dl_skip())return; if(g_cur)g_cur->depthMask=m?1:0; }
void WINAPI glColorMask(BYTE r,BYTE g,BYTE b,BYTE a){ DCmd*dc=dl_rec(DL_COLORMASK); if(dc){dc->i[0]=r;dc->i[1]=g;dc->i[2]=b;dc->i[3]=a;} if(dl_skip())return; if(g_cur){g_cur->cmask[0]=!!r;g_cur->cmask[1]=!!g;g_cur->cmask[2]=!!b;g_cur->cmask[3]=!!a;} }
void WINAPI glGetIntegerv(DWORD n,int* p){ Ctx*c=g_cur; if(!p)return;
  if(n==0x0D33)*p=4096;
  else if(n==0x8073)*p=256;
  else if(n==0x806E)*p=c?c->unpackImgH:0;
  else if(n==0x806D)*p=c?c->unpackSkipImg:0;
  else if(n==0x84E2)*p=4;
  else if(n==0x80AB)*p=c?c->sampleCoverageInvert:0;
  else if(n==0x80A8||n==0x80A9)*p=0;
  else if(n==0x84E0)*p=0x84C0+(c?c->activeTex:0);
  else if(n==0x84E1)*p=0x84C0+(c?c->clientActiveTex:0);
  else if(n==0x8069){ int sl=c?*unit_slot(c,c->activeTex,0x0DE1):-1;
    *p=(c&&sl>=0)?(int)c->texs[sl].id:0; }
  else if(n==0x806A){ int sl=c?*unit_slot(c,c->activeTex,0x806F):-1;
    *p=(c&&sl>=0)?(int)c->texs[sl].id:0; }
  else if(n==0x851C)*p=1024;
  else if(n==0x86A2)*p=6; /* NUM_COMPRESSED_TEXTURE_FORMATS */
  else if(n==0x84FD)*p=4; /* MAX_TEXTURE_LOD_BIAS */
  else if(n==0x8894)*p=c?(int)c->boundArray:0; /* ARRAY_BUFFER_BINDING */
  else if(n==0x8895)*p=c?(int)c->boundElem:0; /* ELEMENT_ARRAY_BUFFER_BINDING */
  else if(n==0x8865)*p=c?(int)c->activeQuery:0; /* CURRENT_QUERY */
  else if(n==0x86A3){ p[0]=0x83F0; p[1]=0x83F1; p[2]=0x83F2;
    p[3]=0x83F3; p[4]=0x83F4; p[5]=0x83F5; }
  else if(n==0x8514){ int sl=c?*unit_slot(c,c->activeTex,0x8513):-1;
    *p=(c&&sl>=0)?(int)c->texs[sl].id:0; }
  else if(!c)*p=0;
  else if(n==0x0DD1)*p=c->grid1n;
  else if(n==0x0DD3){ p[0]=c->grid2nu; p[1]=c->grid2nv; }
  else if(n==0x0D30)*p=8;
  else if(eval_cap_get(c,n)>=0)*p=eval_cap_get(c,n);
  else if(n==0x0B32)*p=(int)c->listBase;
  else if(n==0x0B33)*p=(int)c->recId;
  else if(n==0x0B08)*p=c->rpValid;
  else if(n==0x0CF0)*p=c->unpackSwap;
  else if(n==0x0CF1)*p=c->unpackLsb;
  else if(n==0x0CF2)*p=c->unpackRowLen;
  else if(n==0x0CF3)*p=c->unpackSkipRows;
  else if(n==0x0CF4)*p=c->unpackSkipPix;
  else if(n==0x0CF5)*p=c->unpackAlign;
  else if(n==0x0D00)*p=c->packSwap;
  else if(n==0x0D01)*p=c->packLsb;
  else if(n==0x0D02)*p=c->packRowLen;
  else if(n==0x0D03)*p=c->packSkipRows;
  else if(n==0x0D04)*p=c->packSkipPix;
  else if(n==0x0D05)*p=c->packAlign;
  else if(n==0x0D10)*p=c->mapColor;
  else if(n==0x0D11)*p=c->mapStencil;
  else if(n==0x0D12)*p=c->trIndexShift;
  else if(n==0x0D13)*p=c->trIndexOffset;
  else if(n>=0x0CB0&&n<=0x0CB9){
    static const int ord[10]={0,1,2,3,4,5,2,3,4,5};
    *p=c->mapSize[ord[n-0x0CB0]]; }
  else if(n==0x0C40)*p=c->renderMode;
  else if(n==0x0D70)*p=c->nameDepth;
  else if(n==0x0D37)*p=64;
  else if(n==0x0DF4)*p=c->selSize;
  else if(n==0x0DF1)*p=c->fbSize;
  else if(n==0x0DF2)*p=c->fbType;
  else if(n==0x0BA2){ p[0]=c->vx;p[1]=c->vy;p[2]=c->vw;p[3]=c->vh; }
  else if(n==0x0B40){ p[0]=c->polyModeFront; p[1]=c->polyModeBack; }
  else if(n==0x0B45)*p=c->cullFaceMode;
  else if(n==0x0B46)*p=c->frontFace;
  else if(n==0x0B54)*p=c->shadeModel;
  else if(n==0x0B25)*p=(int)c->stipplePattern;
  else if(n==0x0B26)*p=c->stippleFactor;
  else if(n==0x0BF0)*p=c->logicOp;
  else if(n==0x8009)*p=c->blendEq;
  else if(n==0x80E8||n==0x80E9)*p=1048576;
  else if(n==0x84E2)*p=4;
  else if(n==0x80C9)*p=c->blendSrc; else if(n==0x80C8)*p=c->blendDst;
  else if(n==0x80CB)*p=c->blendSrcA; else if(n==0x80CA)*p=c->blendDstA;
  else if(n==0x8450)*p=c->fogCoordSrc;
  else if(n==0x0BE1)*p=c->blendSrc;
  else if(n==0x0BE0)*p=c->blendDst;
  else if(n==0x0C21)*p=(int)c->indexMask;
  else if(n==0x0B43)*p=c->edgeFlag;
  else if(n==0x0B44)*p=c->cullTest;
  else if(n==0x0B24)*p=c->lineStippleOn;
  else if(n==0x0B42)*p=c->polyStippleOn;
  else if(n==0x0BF2)*p=c->logicOpOn;
  else if(n==0x8037)*p=c->polyOffFill;
  else if(n==0x2A02)*p=c->polyOffLine;
  else if(n==0x2A01)*p=c->polyOffPoint;
  else if(n==0x0B22){ p[0]=1; p[1]=64; }
  else if(n==0x0B12){ p[0]=1; p[1]=64; }
  else *p=0; }
void WINAPI glGetBooleanv(DWORD n,BYTE* p){ int v=0;
  if(!p)return; glGetIntegerv(n,&v); *p=(BYTE)(v!=0); }
void WINAPI glGetFloatv(DWORD n,float* p){
  if(!p)return;
  if(g_cur&&n==0x0BA6)mat_copy(p,g_cur->mv);
  else if(g_cur&&n==0x0BA7)mat_copy(p,g_cur->proj);
  else if(g_cur&&n==0x0BA8)mat_copy(p,g_cur->tex);
  else if(g_cur&&n==0x0B07){ p[0]=g_cur->rpX;p[1]=g_cur->rpY;
    p[2]=g_cur->rpZ;p[3]=g_cur->rpW; }
  else if(g_cur&&n==0x0B04){ p[0]=g_cur->rpR;p[1]=g_cur->rpG;
    p[2]=g_cur->rpB;p[3]=g_cur->rpA; }
  else if(g_cur&&n==0x8005){ p[0]=g_cur->blendColor[0];p[1]=g_cur->blendColor[1];p[2]=g_cur->blendColor[2];p[3]=g_cur->blendColor[3]; }
  else if(g_cur&&n==0x80AA)*p=g_cur->sampleCoverage;
  else if(n==0x84FD)*p=4.0f; /* MAX_TEXTURE_LOD_BIAS */
  else if(g_cur&&n==0x0B21)*p=g_cur->lineWidth;
  else if(g_cur&&n==0x0B11)*p=g_cur->pointSize;
  else if(g_cur&&n==0x8126)*p=g_cur->pointMin;
  else if(g_cur&&n==0x8127)*p=g_cur->pointMax;
  else if(g_cur&&n==0x8128)*p=g_cur->pointFade;
  else if(g_cur&&n==0x8129){ p[0]=g_cur->pointAtt[0];p[1]=g_cur->pointAtt[1];p[2]=g_cur->pointAtt[2]; }
  else if(g_cur&&n==0x8459){ p[0]=g_cur->secR;p[1]=g_cur->secG;p[2]=g_cur->secB; }
  else if(g_cur&&n==0x8451)*p=g_cur->fogCoordCur;
  else if(g_cur&&n==0x8038)*p=g_cur->polyOffFactor;
  else if(g_cur&&n==0x2A00)*p=g_cur->polyOffUnits;
  else if(g_cur&&n==0x0D16)*p=g_cur->zoomX;
  else if(g_cur&&n==0x0D17)*p=g_cur->zoomY;
  else if(g_cur&&n==0x0D14)*p=g_cur->trScale[0];
  else if(g_cur&&n==0x0D15)*p=g_cur->trBias[0];
  else if(g_cur&&n==0x0D18)*p=g_cur->trScale[1];
  else if(g_cur&&n==0x0D19)*p=g_cur->trBias[1];
  else if(g_cur&&n==0x0D1A)*p=g_cur->trScale[2];
  else if(g_cur&&n==0x0D1B)*p=g_cur->trBias[2];
  else if(g_cur&&n==0x0D1C)*p=g_cur->trScale[3];
  else if(g_cur&&n==0x0D1D)*p=g_cur->trBias[3];
  else if(g_cur&&n==0x0D1E)*p=g_cur->trDepthScale;
  else if(g_cur&&n==0x0D1F)*p=g_cur->trDepthBias;
  else if(g_cur&&n==0x0DD0){ p[0]=g_cur->grid1u1; p[1]=g_cur->grid1u2; }
  else if(g_cur&&n==0x0DD2){ p[0]=g_cur->grid2u1; p[1]=g_cur->grid2u2;
    p[2]=g_cur->grid2v1; p[3]=g_cur->grid2v2; }
  else *p=0;
}
void WINAPI glGetDoublev(DWORD n,double* p){
  float t[16]; int i; if(!p)return; glGetFloatv(n,t);
  if(n==0x0BA6||n==0x0BA7||n==0x0BA8){ for(i=0;i<16;i++)p[i]=t[i]; }
  else if(n==0x0DD2){ for(i=0;i<4;i++)p[i]=t[i]; }
  else if(n==0x0DD0){ p[0]=t[0]; p[1]=t[1]; }
  else *p=t[0];
}
static Tex* tex_find(Ctx*c,DWORD id,int create,DWORD target){
  int i,free_i=-1; unsigned short*hint=&c->texHint[(id^(target<<7))&4095];
  if(*hint&&c->texs[*hint-1].id==id&&c->texs[*hint-1].target==target)
    return &c->texs[*hint-1];
  for(i=0;i<c->texTop;i++){ if(c->texs[i].id==id&&c->texs[i].target==target){
      *hint=(unsigned short)(i+1); return &c->texs[i]; }
    if(!c->texs[i].id&&!c->texs[i].target&&free_i<0)free_i=i; }
  if(free_i<0&&c->texTop<TEX_MAX)free_i=c->texTop;
  if(!create||free_i<0)return NULL;
  if(free_i>=c->texTop)c->texTop=free_i+1;
  *hint=(unsigned short)(free_i+1);
  z(&c->texs[free_i],sizeof(Tex)); c->texs[free_i].id=id;
  c->texs[free_i].target=target;
  c->texs[free_i].wrapS=0x2901; c->texs[free_i].wrapT=0x2901;
  c->texs[free_i].wrapR=0x2901;
  c->texs[free_i].minF=0x2700; c->texs[free_i].magF=0x2601;
  c->texs[free_i].maxLevel=1000;
  c->texs[free_i].minLod=-1000.0f; c->texs[free_i].maxLod=1000.0f;
  return &c->texs[free_i];
}
static Tex* tex_bound_for(Ctx*c,DWORD target){
  int*slot;
  if(!c)return NULL;
  slot=unit_slot(c,c->activeTex,target);
  if(*slot<0){ Tex*t=tex_find(c,0,1,tex_norm_target(target));
    if(t)*slot=(int)(t-c->texs); }
  return *slot>=0?&c->texs[*slot]:NULL;
}
static Tex* tex_bound(Ctx*c){ return tex_bound_for(c,0x0DE1); }
void WINAPI glTexParameteri(DWORD t,DWORD n,int v){
  Tex*tx; DCmd*dc=dl_rec(DL_TEXPARAMI);
  if(dc){dc->i[0]=(int)t;dc->i[1]=(int)n;dc->i[2]=v;}
  if(dl_skip())return;
  tx=g_cur?tex_bound_for(g_cur,t):NULL; if(!tx)return;
  if(n==0x2802)tx->wrapS=v; else if(n==0x2803)tx->wrapT=v;
  else if(n==0x8072)tx->wrapR=v;
  else if(n==0x2801)tx->minF=v; else if(n==0x2800)tx->magF=v;
  else if(n==0x884C)tx->cmpMode=v; /* TEXTURE_COMPARE_MODE */
  else if(n==0x884D)tx->cmpFunc=v; /* TEXTURE_COMPARE_FUNC */
  else if(n==0x884E)tx->depthMode=v; /* DEPTH_TEXTURE_MODE: note
     0x884E is also COMPARE_R_TO_TEXTURE value, distinct pname */
  else if(n==0x8191){ tx->genMip=v; /* GENERATE_MIPMAP (GL 1.4) */
    if(v&&tx->rgba&&tx->d<=1)tex_gen_mips(tx); }
  else if(n==0x813C)tx->baseLevel=v<0?0:v; /* TEXTURE_BASE_LEVEL */
  else if(n==0x813D)tx->maxLevel=v<0?0:v; /* TEXTURE_MAX_LEVEL */
  else if(n==0x813A)tx->minLod=(float)v; /* TEXTURE_MIN_LOD */
  else if(n==0x813B)tx->maxLod=(float)v; /* TEXTURE_MAX_LOD */
}
void WINAPI glTexParameterf(DWORD t,DWORD n,float v){
  if(n==0x813A||n==0x813B){ Tex*tx=g_cur?tex_bound_for(g_cur,t):NULL;
    if(tx){ if(n==0x813A)tx->minLod=v; else tx->maxLod=v; } return; }
  glTexParameteri(t,n,(int)v); }
void WINAPI glGenerateMipmap(DWORD t){ Tex*tx;
  if(!g_cur||dl_skip())return; tx=tex_bound_for(g_cur,t);
  if(tx&&tx->rgba&&tx->d<=1)tex_gen_mips(tx); }
void WINAPI glGenerateMipmapEXT(DWORD t){ glGenerateMipmap(t); }
void WINAPI glTexEnvi(DWORD t,DWORD n,int v){ DCmd*dc=dl_rec(DL_TEXENVI);
  if(dc){dc->i[0]=(int)t;dc->i[1]=(int)n;dc->i[2]=v;}
  if(dl_skip())return; (void)t;
  if(!g_cur)return;
  { int u2=g_cur->activeTex;
    if(n==0x2200){ if(u2==0)g_cur->texEnvMode=v;
      else g_cur->utexEnvMode[u2-1]=v; }
    else if(n==0x8571)g_cur->combRgb[u2]=v;
    else if(n==0x8572)g_cur->combAlpha[u2]=v;
    else if(n>=0x8580&&n<=0x8582)g_cur->combSrcRgb[u2][n-0x8580]=v;
    else if(n>=0x8588&&n<=0x858A)g_cur->combSrcAlpha[u2][n-0x8588]=v;
    else if(n>=0x8590&&n<=0x8592)g_cur->combOpRgb[u2][n-0x8590]=v;
    else if(n>=0x8598&&n<=0x859A)g_cur->combOpAlpha[u2][n-0x8598]=v;
    else if(n==0x8573)g_cur->combRgbScale[u2]=(float)v;
    else if(n==0x0D1C)g_cur->combAlphaScale[u2]=(float)v; } }
static int tex_fmt_ok(DWORD fm){
  switch(fm){ case 0x1903: case 0x1904: case 0x1905: case 0x1906:
    case 0x1902: case 0x1907: case 0x1908: case 0x1909: case 0x190A:
    case 0x80E0: case 0x80E1: return 1; default: return 0; } }
static int tex_data_bytes(Ctx*c,int w,int h,DWORD fm,DWORD ty){
  int stride=pix_stride(w,fm,ty,c->unpackAlign,c->unpackRowLen);
  int rowb=(c->unpackSkipPix+w)*pix_bpp_bits(fm,ty)/8;
  return stride*(c->unpackSkipRows+h-1)+rowb; }
static void tex_fetch_px(Ctx*c,const BYTE*src,int x,int y,int w,
                         DWORD fm,DWORD ty,BYTE*dst){
  float rgba[4],idx; int k,stride;
  if(!src){ dst[0]=dst[1]=dst[2]=dst[3]=255; return; }
  stride=pix_stride(w,fm,ty,c->unpackAlign,c->unpackRowLen);
  pix_fetch(c,src+(c->unpackSkipRows+y)*stride
              +(c->unpackSkipPix+x)*pix_bpp_bits(fm,ty)/8,
            fm,ty,c->unpackSwap,rgba,&idx);
  for(k=0;k<4;k++){ float v=rgba[k]*255.0f+0.5f;
    dst[k]=(BYTE)(v<0?0:(v>255?255:v)); } }
void WINAPI glTexImage2D(DWORD t,int l,int f,int w,int h,int bd,DWORD fm,DWORD ty,const void* p){ fw_dirty_bound(t); { volatile DWORD*q=gl_wst(); q[40]++; if(w>0&&h>0)q[41]+=(DWORD)(w*h); } /* r745 */
  Tex*tx; const BYTE*src=(const BYTE*)p; int x,y;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_TEXIMAGE);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=(int)ty;
      dc->f[0]=(float)f; dc->f[1]=(float)w; dc->f[2]=(float)h;
      dc->f[3]=(float)bd;
      if(src&&g_cur&&tex_fmt_ok(fm)&&w>0&&h>0){
        int nb=tex_data_bytes(g_cur,w,h,fm,ty),j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)nb);
        if(dc->data)for(j=0;j<nb;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  (void)bd;
  if(!g_cur||l<0||l>12||w<=0||h<=0||w>4096||h>4096||!tex_fmt_ok(fm))return;
  tx=tex_bound_for(g_cur,t); if(!tx)return;
  if(l>0){ /* mip level upload (2D only) */
    if(t>=0x8515&&t<=0x851A)return;
    if(tx->mip[l-1])HeapFree(GetProcessHeap(),0,tx->mip[l-1]);
    tx->mip[l-1]=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)w*h*4);
    if(!tx->mip[l-1]){ tx->mipW[l-1]=tx->mipH[l-1]=0; return; }
    tx->mipW[l-1]=w; tx->mipH[l-1]=h;
    for(y=0;y<h;y++)for(x=0;x<w;x++)
      tex_fetch_px(g_cur,src,x,y,w,fm,ty,&tx->mip[l-1][(y*w+x)*4]);
    return; }
  tx->intFmt=f;
  { int face=(t>=0x8515&&t<=0x851A)?(int)(t-0x8515):-1;
    int slices=face>=0?6:1, off=face>=0?face*w*h:0;
    if(face<0||!tx->rgba||tx->w!=w||tx->h!=h||tx->d!=6){
      if(tx->comp){ HeapFree(GetProcessHeap(),0,tx->comp);
        tx->comp=NULL; tx->compFmt=0; tx->compSize=0; }
      if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba);
      tx->w=w; tx->h=h; tx->d=slices;
      tx->rgba=(BYTE*)HeapAlloc(GetProcessHeap(),8,
                                (DWORD)w*h*slices*4);
      if(!tx->rgba){ tx->w=tx->h=tx->d=0; return; } }
    for(y=0;y<h;y++)for(x=0;x<w;x++)
      tex_fetch_px(g_cur,src,x,y,w,fm,ty,
                   &tx->rgba[(off+y*w+x)*4]);
    if(face<0){ tex_free_mips(tx);
      if(tx->genMip)tex_gen_mips(tx); } }
}
void WINAPI glTexSubImage2D(DWORD t,int l,int xo,int yo,int w,int h,DWORD fm,DWORD ty,const void* p){ fw_dirty_bound(t); { volatile DWORD*q=gl_wst(); q[42]++; if(w>0&&h>0)q[43]+=(DWORD)(w*h); } /* r745 */
  Tex*tx; const BYTE*src=(const BYTE*)p; int x,y;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_TEXSUBIMAGE);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=(int)ty;
      dc->f[0]=(float)xo; dc->f[1]=(float)yo; dc->f[2]=(float)w;
      dc->f[3]=(float)h;
      if(src&&g_cur&&tex_fmt_ok(fm)&&w>0&&h>0){
        int nb=tex_data_bytes(g_cur,w,h,fm,ty),j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)nb);
        if(dc->data)for(j=0;j<nb;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  if(!g_cur||l<0||l>12||!src||w<=0||h<=0||!tex_fmt_ok(fm))return;
  tx=tex_bound_for(g_cur,t); if(!tx)return;
  if(l>0){ if(!tx->mip[l-1])return;
    for(y=0;y<h;y++)for(x=0;x<w;x++){ int dx=xo+x,dy=yo+y;
      if(dx<0||dy<0||dx>=tx->mipW[l-1]||dy>=tx->mipH[l-1])continue;
      tex_fetch_px(g_cur,src,x,y,w,fm,ty,
                   &tx->mip[l-1][(dy*tx->mipW[l-1]+dx)*4]); }
    return; }
  if(!tx->rgba)return;
  { int off=(t>=0x8515&&t<=0x851A&&tx->d>=6)
      ?(int)(t-0x8515)*tx->w*tx->h:0;
    for(y=0;y<h;y++)for(x=0;x<w;x++){
      int dx=xo+x,dy=yo+y;
      if(dx<0||dy<0||dx>=tx->w||dy>=tx->h)continue;
      tex_fetch_px(g_cur,src,x,y,w,fm,ty,
                   &tx->rgba[(off+dy*tx->w+dx)*4]); }
    if(tx->genMip&&tx->d<=1)tex_gen_mips(tx); }
}
static int tex_img_stride(Ctx*c,int w,int h,DWORD fm,DWORD ty){
  int rows=c->unpackImgH>0?c->unpackImgH:h;
  return pix_stride(w,fm,ty,c->unpackAlign,c->unpackRowLen)*rows; }
static int tex_data_bytes3(Ctx*c,int w,int h,int d,DWORD fm,DWORD ty){
  int stride=pix_stride(w,fm,ty,c->unpackAlign,c->unpackRowLen);
  int rowb=(c->unpackSkipPix+w)*pix_bpp_bits(fm,ty)/8;
  return tex_img_stride(c,w,h,fm,ty)*(c->unpackSkipImg+d-1)
       + stride*(c->unpackSkipRows+h-1)+rowb; }
static void tex_fetch_px3(Ctx*c,const BYTE*src,int x,int y,int zz,int w,
                          int h,DWORD fm,DWORD ty,BYTE*dst){
  float rgba[4],idx; int k,stride;
  if(!src){ dst[0]=dst[1]=dst[2]=dst[3]=255; return; }
  stride=pix_stride(w,fm,ty,c->unpackAlign,c->unpackRowLen);
  pix_fetch(c,src+(c->unpackSkipImg+zz)*tex_img_stride(c,w,h,fm,ty)
              +(c->unpackSkipRows+y)*stride
              +(c->unpackSkipPix+x)*pix_bpp_bits(fm,ty)/8,
            fm,ty,c->unpackSwap,rgba,&idx);
  for(k=0;k<4;k++){ float v=rgba[k]*255.0f+0.5f;
    dst[k]=(BYTE)(v<0?0:(v>255?255:v)); } }
void WINAPI glTexImage3D(DWORD t,int l,int f,int w,int h,int d,int bd,
                         DWORD fm,DWORD ty,const void* p){ fw_dirty_bound(t);
  Tex*tx; const BYTE*src=(const BYTE*)p; int x,y,zz;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_TEXIMAGE3D);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=(int)ty;
      dc->f[0]=(float)f; dc->f[1]=(float)w; dc->f[2]=(float)h;
      dc->f[3]=(float)d; dc->f[4]=(float)bd;
      if(src&&g_cur&&tex_fmt_ok(fm)&&w>0&&h>0&&d>0){
        int nb=tex_data_bytes3(g_cur,w,h,d,fm,ty),j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)nb);
        if(dc->data)for(j=0;j<nb;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  (void)bd;
  if(!g_cur||l!=0||w<=0||h<=0||d<=0||w>4096||h>4096||d>256
     ||(double)w*h*d>67108864.0||!tex_fmt_ok(fm))return;
  tx=tex_bound_for(g_cur,0x806F); if(!tx)return;
  tx->intFmt=f;
  if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba);
  tx->w=w; tx->h=h; tx->d=d;
  tx->rgba=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)w*h*d*4);
  if(!tx->rgba){ tx->w=tx->h=tx->d=0; return; }
  for(zz=0;zz<d;zz++)for(y=0;y<h;y++)for(x=0;x<w;x++)
    tex_fetch_px3(g_cur,src,x,y,zz,w,h,fm,ty,
                  &tx->rgba[((zz*h+y)*w+x)*4]);
}
void WINAPI glTexSubImage3D(DWORD t,int l,int xo,int yo,int zo,int w,int h,
                            int d,DWORD fm,DWORD ty,const void* p){
  Tex*tx; const BYTE*src=(const BYTE*)p; int x,y,zz;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_TEXSUBIMAGE3D);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=(int)ty;
      dc->f[0]=(float)xo; dc->f[1]=(float)yo; dc->f[2]=(float)zo;
      dc->f[3]=(float)w; dc->f[4]=(float)h; dc->f[5]=(float)d;
      if(src&&g_cur&&tex_fmt_ok(fm)&&w>0&&h>0&&d>0){
        int nb=tex_data_bytes3(g_cur,w,h,d,fm,ty),j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)nb);
        if(dc->data)for(j=0;j<nb;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  (void)t;
  if(!g_cur||l!=0||!src||w<=0||h<=0||d<=0||!tex_fmt_ok(fm))return;
  tx=tex_bound_for(g_cur,0x806F); if(!tx||!tx->rgba)return;
  for(zz=0;zz<d;zz++)for(y=0;y<h;y++)for(x=0;x<w;x++){
    int dx=xo+x,dy=yo+y,dz=zo+zz;
    if(dx<0||dy<0||dz<0||dx>=tx->w||dy>=tx->h||dz>=tx->d)continue;
    tex_fetch_px3(g_cur,src,x,y,zz,w,h,fm,ty,
                  &tx->rgba[((dz*tx->h+dy)*tx->w+dx)*4]);
  }
}
static void copy_fb_px(Ctx*c,int sx,int sy,BYTE*dst){
  DWORD px=0xFF000000u;
  if(sx>=0&&sy>=0&&sx<c->w&&sy<c->h)px=c->fb[(c->h-1-sy)*c->w+sx];
  dst[0]=(BYTE)(px>>16); dst[1]=(BYTE)(px>>8);
  dst[2]=(BYTE)px; dst[3]=(BYTE)(px>>24); }

/* ---- texture compression (GL 1.3 core / S3TC): DXT1/3/5 decoded
   to RGBA at upload; raw blocks retained for GetCompressedTexImage.
   Formats: 83F0/83F1 DXT1 RGB/RGBA, 83F2/83F3 DXT3, 83F4/83F5 DXT5. */
static int dxt_kind(DWORD fm){ /* 1/3/5, 0 = unsupported */
  if(fm==0x83F0||fm==0x83F1)return 1;
  if(fm==0x83F2||fm==0x83F3)return 3;
  if(fm==0x83F4||fm==0x83F5)return 5;
  return 0; }
static int dxt_block_bytes(DWORD fm){ return dxt_kind(fm)==1?8:16; }
static int dxt_image_bytes(DWORD fm,int w,int h,int d){
  return ((w+3)/4)*((h+3)/4)*dxt_block_bytes(fm)*d; }
static void dxt565(unsigned v,BYTE*out){
  int r=(v>>11)&31,g=(v>>5)&63,b=v&31;
  out[0]=(BYTE)((r<<3)|(r>>2)); out[1]=(BYTE)((g<<2)|(g>>4));
  out[2]=(BYTE)((b<<3)|(b>>2)); out[3]=255; }
static void dxt_block(DWORD fm,const BYTE*src,BYTE out[16][4]){
  int kind=dxt_kind(fm),i; const BYTE*cb=src+(kind==1?0:8);
  unsigned c0=cb[0]|(cb[1]<<8),c1=cb[2]|(cb[3]<<8);
  unsigned bits=(unsigned)cb[4]|((unsigned)cb[5]<<8)
    |((unsigned)cb[6]<<16)|((unsigned)cb[7]<<24);
  BYTE col[4][4];
  dxt565(c0,col[0]); dxt565(c1,col[1]);
  if(kind!=1||c0>c1){
    for(i=0;i<3;i++){ col[2][i]=(BYTE)((2*col[0][i]+col[1][i])/3);
      col[3][i]=(BYTE)((col[0][i]+2*col[1][i])/3); }
    col[2][3]=col[3][3]=255;
  } else {
    for(i=0;i<3;i++)col[2][i]=(BYTE)((col[0][i]+col[1][i])/2);
    col[2][3]=255; col[3][0]=col[3][1]=col[3][2]=0;
    col[3][3]=(fm==0x83F1)?0:255; }
  for(i=0;i<16;i++){ int idx=(bits>>(2*i))&3,k;
    for(k=0;k<4;k++)out[i][k]=col[idx][k]; }
  if(kind==3){ for(i=0;i<16;i++){ int a=(i&1)?(src[i/2]>>4):(src[i/2]&15);
      out[i][3]=(BYTE)((a<<4)|a); } }
  else if(kind==5){ int a0=src[0],a1=src[1]; BYTE at[8];
    unsigned long long ab=0;
    at[0]=(BYTE)a0; at[1]=(BYTE)a1;
    if(a0>a1){ for(i=1;i<7;i++)at[i+1]=(BYTE)(((7-i)*a0+i*a1)/7); }
    else { for(i=1;i<5;i++)at[i+1]=(BYTE)(((5-i)*a0+i*a1)/5);
      at[6]=0; at[7]=255; }
    for(i=0;i<6;i++)ab|=((unsigned long long)src[2+i])<<(8*i);
    for(i=0;i<16;i++)out[i][3]=at[(ab>>(3*i))&7]; }
}
/* decode w x h (x d slices) into tx->rgba at (xo,yo,zo), clipped */
static void dxt_decode_into(Tex*tx,DWORD fm,const BYTE*src,
                            int xo,int yo,int zo,int w,int h,int d){
  int bb=dxt_block_bytes(fm),bx,by,zz,px,py;
  BYTE blk[16][4];
  for(zz=0;zz<d;zz++)for(by=0;by<(h+3)/4;by++)for(bx=0;bx<(w+3)/4;bx++){
    const BYTE*bp=src+((zz*((h+3)/4)+by)*((w+3)/4)+bx)*bb;
    dxt_block(fm,bp,blk);
    for(py=0;py<4;py++)for(px=0;px<4;px++){
      int dx=xo+bx*4+px,dy=yo+by*4+py,dz=zo+zz,k;
      if(dx<0||dy<0||dz<0||dx>=tx->w||dy>=tx->h||dz>=tx->d)continue;
      if(bx*4+px>=w||by*4+py>=h)continue;
      for(k=0;k<4;k++)
        tx->rgba[((dz*tx->h+dy)*tx->w+dx)*4+k]=blk[py*4+px][k]; } }
}
static void comp_store(Tex*tx,DWORD fm,const BYTE*src,int size){
  if(tx->comp)HeapFree(GetProcessHeap(),0,tx->comp);
  tx->comp=NULL; tx->compFmt=(int)fm; tx->compSize=size;
  if(src&&size>0){ tx->comp=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)size);
    if(tx->comp){ int i; for(i=0;i<size;i++)tx->comp[i]=src[i]; }
    else tx->compSize=0; } }
void WINAPI glCompressedTexImage2D(DWORD t,int l,DWORD fm,int w,int h,
                                   int bd,int size,const void* p){ fw_dirty_bound(t);
  Tex*tx; const BYTE*src=(const BYTE*)p;
  { volatile DWORD*q=gl_wst(); q[46]++; if(size>0)q[47]+=(DWORD)size; } /* r745 */
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_COMPRESSEDTEXIMAGE2D);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=size;
      dc->f[0]=(float)w; dc->f[1]=(float)h; dc->f[2]=(float)bd;
      if(src&&size>0){ int j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)size);
        if(dc->data)for(j=0;j<size;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  (void)bd;
  if(!g_cur||l!=0||w<=0||h<=0||w>4096||h>4096||!dxt_kind(fm))return;
  if(size<dxt_image_bytes(fm,w,h,1))return;
  tx=tex_bound_for(g_cur,t); if(!tx)return;
  { int face=(t>=0x8515&&t<=0x851A)?(int)(t-0x8515):-1;
    int slices=face>=0?6:1;
    if(face<0||!tx->rgba||tx->w!=w||tx->h!=h||tx->d!=6){
      if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba);
      tx->w=w; tx->h=h; tx->d=slices;
      tx->rgba=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)w*h*slices*4);
      if(!tx->rgba){ tx->w=tx->h=tx->d=0; return; } }
    if(src)dxt_decode_into(tx,fm,src,0,0,face>=0?face:0,w,h,1);
    if(face<0)comp_store(tx,fm,src,size); }
}
void WINAPI glCompressedTexSubImage2D(DWORD t,int l,int xo,int yo,int w,
                                      int h,DWORD fm,int size,
                                      const void* p){ fw_dirty_bound(t);
  Tex*tx; const BYTE*src=(const BYTE*)p;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_COMPRESSEDTEXSUBIMAGE2D);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=size;
      dc->f[0]=(float)xo; dc->f[1]=(float)yo; dc->f[2]=(float)w;
      dc->f[3]=(float)h;
      if(src&&size>0){ int j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)size);
        if(dc->data)for(j=0;j<size;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  if(!g_cur||l!=0||!src||w<=0||h<=0||!dxt_kind(fm))return;
  if(size<dxt_image_bytes(fm,w,h,1))return;
  tx=tex_bound_for(g_cur,t); if(!tx||!tx->rgba)return;
  dxt_decode_into(tx,fm,src,xo,yo,
                  (t>=0x8515&&t<=0x851A&&tx->d>=6)?(int)(t-0x8515):0,
                  w,h,1);
}
void WINAPI glCompressedTexImage1D(DWORD t,int l,DWORD fm,int w,int bd,
                                   int size,const void* p){
  (void)t; glCompressedTexImage2D(0x0DE1,l,fm,w,1,bd,size,p); }
void WINAPI glCompressedTexSubImage1D(DWORD t,int l,int xo,int w,DWORD fm,
                                      int size,const void* p){
  (void)t; glCompressedTexSubImage2D(0x0DE1,l,xo,0,w,1,fm,size,p); }
void WINAPI glCompressedTexImage3D(DWORD t,int l,DWORD fm,int w,int h,
                                   int d,int bd,int size,const void* p){
  Tex*tx; const BYTE*src=(const BYTE*)p; (void)t;(void)bd;
  if(!g_cur||l!=0||w<=0||h<=0||d<=0||w>4096||h>4096||d>256
     ||!dxt_kind(fm)||size<dxt_image_bytes(fm,w,h,d))return;
  tx=tex_bound_for(g_cur,0x806F); if(!tx)return;
  if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba);
  tx->w=w; tx->h=h; tx->d=d;
  tx->rgba=(BYTE*)HeapAlloc(GetProcessHeap(),8,(DWORD)w*h*d*4);
  if(!tx->rgba){ tx->w=tx->h=tx->d=0; return; }
  if(src)dxt_decode_into(tx,fm,src,0,0,0,w,h,d);
  comp_store(tx,fm,src,size);
}
void WINAPI glCompressedTexSubImage3D(DWORD t,int l,int xo,int yo,int zo,
                                      int w,int h,int d,DWORD fm,int size,
                                      const void* p){
  Tex*tx; const BYTE*src=(const BYTE*)p; (void)t;
  if(!g_cur||l!=0||!src||w<=0||h<=0||d<=0||!dxt_kind(fm)
     ||size<dxt_image_bytes(fm,w,h,d))return;
  tx=tex_bound_for(g_cur,0x806F); if(!tx||!tx->rgba)return;
  dxt_decode_into(tx,fm,src,xo,yo,zo,w,h,d);
}
void WINAPI glGetCompressedTexImage(DWORD t,int l,void* img){
  Tex*tx; int i;
  if(!g_cur||l!=0||!img)return;
  tx=tex_bound_for(g_cur,t); if(!tx||!tx->comp)return;
  for(i=0;i<tx->compSize;i++)((BYTE*)img)[i]=tx->comp[i];
}

void WINAPI glCopyTexImage2D(DWORD t,int l,DWORD f,int x,int y,int w,int h,
                             int bd){ fw_dirty_bound(t); fw_sync(g_cur);
  Tex*tx; int i,j;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_COPYTEXIMAGE);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->f[0]=(float)(int)f;
      dc->f[1]=(float)x; dc->f[2]=(float)y; dc->f[3]=(float)w;
      dc->f[4]=(float)h; dc->f[5]=(float)bd; }
    if(dl_skip())return; }
  (void)f;(void)bd;
  if(!g_cur||l!=0||w<=0||h<=0||w>4096||h>4096)return;
  ctx_size(g_cur); if(!g_cur->fb)return;
  tx=tex_bound_for(g_cur,t); if(!tx)return;
  { int face=(t>=0x8515&&t<=0x851A)?(int)(t-0x8515):-1;
    int slices=face>=0?6:1, off=face>=0?face*w*h:0;
    if(face<0||!tx->rgba||tx->w!=w||tx->h!=h||tx->d!=6){
      if(tx->comp){ HeapFree(GetProcessHeap(),0,tx->comp);
        tx->comp=NULL; tx->compFmt=0; tx->compSize=0; }
      if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba);
      tx->w=w; tx->h=h; tx->d=slices;
      tx->rgba=(BYTE*)HeapAlloc(GetProcessHeap(),8,
                                (DWORD)w*h*slices*4);
      if(!tx->rgba){ tx->w=tx->h=tx->d=0; return; } }
    for(j=0;j<h;j++)for(i=0;i<w;i++)
      copy_fb_px(g_cur,x+i,y+j,&tx->rgba[(off+j*w+i)*4]);
    if(face<0){ tex_free_mips(tx);
      if(tx->genMip)tex_gen_mips(tx); } }
}
void WINAPI glCopyTexSubImage2D(DWORD t,int l,int xo,int yo,int x,int y,
                                int w,int h){ fw_dirty_bound(t); fw_sync(g_cur);
  Tex*tx; int i,j;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_COPYTEXSUBIMAGE);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->f[0]=(float)xo;
      dc->f[1]=(float)yo; dc->f[2]=(float)x; dc->f[3]=(float)y;
      dc->f[4]=(float)w; dc->f[5]=(float)h; }
    if(dl_skip())return; }
  if(!g_cur||l!=0||w<=0||h<=0)return;
  ctx_size(g_cur); if(!g_cur->fb)return;
  tx=tex_bound_for(g_cur,t); if(!tx||!tx->rgba)return;
  { int off=(t>=0x8515&&t<=0x851A&&tx->d>=6)
      ?(int)(t-0x8515)*tx->w*tx->h:0;
    for(j=0;j<h;j++)for(i=0;i<w;i++){
      int dx=xo+i,dy=yo+j;
      if(dx<0||dy<0||dx>=tx->w||dy>=tx->h)continue;
      copy_fb_px(g_cur,x+i,y+j,
                 &tx->rgba[(off+dy*tx->w+dx)*4]); }
    if(tx->genMip&&tx->d<=1)tex_gen_mips(tx); }
}
void WINAPI glCopyTexSubImage3D(DWORD t,int l,int xo,int yo,int zo,int x,
                                int y,int w,int h){
  Tex*tx; int i,j;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_COPYTEXSUBIMAGE3D);
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->f[0]=(float)xo;
      dc->f[1]=(float)yo; dc->f[2]=(float)zo; dc->f[3]=(float)x;
      dc->f[4]=(float)y; dc->f[5]=(float)w; dc->f[6]=(float)h; }
    if(dl_skip())return; }
  (void)t;
  if(!g_cur||l!=0||w<=0||h<=0)return;
  ctx_size(g_cur); if(!g_cur->fb)return;
  tx=tex_bound_for(g_cur,0x806F); if(!tx||!tx->rgba)return;
  if(zo<0||zo>=tx->d)return;
  for(j=0;j<h;j++)for(i=0;i<w;i++){
    int dx=xo+i,dy=yo+j;
    if(dx<0||dy<0||dx>=tx->w||dy>=tx->h)continue;
    copy_fb_px(g_cur,x+i,y+j,&tx->rgba[((zo*tx->h+dy)*tx->w+dx)*4]); }
}
void WINAPI glBindTexture(DWORD t,DWORD id){ gl_wst()[44]++; /* r745 */
  Tex*tx; DCmd*dc=dl_rec(DL_BINDTEX);
  if(dc){dc->i[0]=(int)t;dc->i[1]=(int)id;}
  if(dl_skip())return;
  if(!g_cur)return;
  tx=tex_find(g_cur,id,1,tex_norm_target(t));
  *unit_slot(g_cur,g_cur->activeTex,t)=tx?(int)(tx-g_cur->texs):-1;
}
int WINAPI glIsTexture(DWORD id){
  return (g_cur&&(tex_find(g_cur,id,0,0x0DE1)
                  ||tex_find(g_cur,id,0,0x806F)
                  ||tex_find(g_cur,id,0,0x8513)))?1:0; }
void WINAPI glGenTextures(int n,DWORD* p){ int i; static DWORD next=1; if(n>0)gl_wst()[45]+=(DWORD)n; /* r745 */ if(p)for(i=0;i<n;i++)p[i]=next++; }
void WINAPI glDeleteTextures(int n,const DWORD* p){
  int i; if(!g_cur||!p)return;
  for(i=0;i<n;i++){ Tex*tx=tex_find(g_cur,p[i],0,0x0DE1);
    if(tx){ if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba); if(tx->comp)HeapFree(GetProcessHeap(),0,tx->comp); tex_free_mips(tx); z(tx,sizeof(Tex)); }
    tx=tex_find(g_cur,p[i],0,0x806F);
    if(tx){ if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba); if(tx->comp)HeapFree(GetProcessHeap(),0,tx->comp); tex_free_mips(tx); z(tx,sizeof(Tex)); }
    tx=tex_find(g_cur,p[i],0,0x8513);
    if(tx){ if(tx->rgba)HeapFree(GetProcessHeap(),0,tx->rgba); if(tx->comp)HeapFree(GetProcessHeap(),0,tx->comp); tex_free_mips(tx); z(tx,sizeof(Tex)); } }
}

/* ---- vertex arrays (GL 1.1 client state) ---- */
typedef struct { int on,size,type,stride; const void*ptr; DWORD buf; } VArr;
static int buf_slot(Ctx*c,DWORD id,int create){
  int i,free_i=-1; if(!c||!id)return -1;
  for(i=0;i<64;i++){ if(c->bufs[i].id==id)return i;
    if(!c->bufs[i].id&&free_i<0)free_i=i; }
  if(create&&free_i>=0){ c->bufs[free_i].id=id; c->bufs[free_i].data=NULL;
    c->bufs[free_i].size=0; c->bufs[free_i].usage=0x88E4;
    c->bufs[free_i].access=0x88B8; c->bufs[free_i].mapped=0;
    return free_i; }
  return -1; }
static BYTE* buf_data(Ctx*c,DWORD id){
  int sl=buf_slot(c,id,0); return sl>=0?c->bufs[sl].data:NULL; }
static DWORD* buf_binding(Ctx*c,DWORD target){
  if(target==0x8892)return &c->boundArray;       /* ARRAY_BUFFER */
  if(target==0x8893)return &c->boundElem;        /* ELEMENT_ARRAY_BUFFER */
  return NULL; }
void WINAPI glGenBuffers(int n,DWORD* p){ int i; static DWORD next=1; if(n>0)gl_wst()[80]+=(DWORD)n; /* r746 */
  if(p)for(i=0;i<n;i++)p[i]=next++; }
void WINAPI glBindBuffer(DWORD target,DWORD id){ DWORD*b; gl_wst()[81]++; /* r746 */
  if(!g_cur)return; b=buf_binding(g_cur,target); if(!b)return;
  *b=id; if(id)buf_slot(g_cur,id,1); }
int WINAPI glIsBuffer(DWORD id){
  return g_cur&&id&&buf_slot(g_cur,id,0)>=0; }
void WINAPI glDeleteBuffers(int n,const DWORD* p){ int i,sl;
  if(!g_cur||!p)return;
  for(i=0;i<n;i++){ if(!p[i])continue;
    if(g_cur->boundArray==p[i])g_cur->boundArray=0;
    if(g_cur->boundElem==p[i])g_cur->boundElem=0;
    sl=buf_slot(g_cur,p[i],0); if(sl<0)continue;
    if(g_cur->bufs[sl].data)
      HeapFree(GetProcessHeap(),0,g_cur->bufs[sl].data);
    g_cur->bufs[sl].id=0; g_cur->bufs[sl].data=NULL;
    g_cur->bufs[sl].size=0; g_cur->bufs[sl].mapped=0; } }
void WINAPI glBufferData(DWORD target,int size,const void*data,
    DWORD usage){ DWORD*b; int sl,k; { volatile DWORD*q=gl_wst(); q[82]++; if(size>0)q[83]+=(DWORD)size; } /* r746 */
  if(!g_cur||size<0)return; b=buf_binding(g_cur,target);
  if(!b||!*b)return; sl=buf_slot(g_cur,*b,1); if(sl<0)return;
  if(g_cur->bufs[sl].data)
    HeapFree(GetProcessHeap(),0,g_cur->bufs[sl].data);
  g_cur->bufs[sl].data=size?(BYTE*)HeapAlloc(GetProcessHeap(),8,
    (DWORD)size):NULL;
  g_cur->bufs[sl].size=size; g_cur->bufs[sl].usage=(int)usage;
  g_cur->bufs[sl].mapped=0;
  if(data&&g_cur->bufs[sl].data)
    for(k=0;k<size;k++)g_cur->bufs[sl].data[k]=((const BYTE*)data)[k]; }
void WINAPI glBufferSubData(DWORD target,int off,int size,
    const void*data){ DWORD*b; int sl,k; gl_wst()[84]++; /* r746 */
  if(!g_cur||!data||off<0||size<0)return;
  b=buf_binding(g_cur,target); if(!b||!*b)return;
  sl=buf_slot(g_cur,*b,0); if(sl<0||!g_cur->bufs[sl].data)return;
  if(off+size>g_cur->bufs[sl].size)return;
  for(k=0;k<size;k++)g_cur->bufs[sl].data[off+k]=((const BYTE*)data)[k]; }
void WINAPI glGetBufferSubData(DWORD target,int off,int size,
    void*data){ DWORD*b; int sl,k;
  if(!g_cur||!data||off<0||size<0)return;
  b=buf_binding(g_cur,target); if(!b||!*b)return;
  sl=buf_slot(g_cur,*b,0); if(sl<0||!g_cur->bufs[sl].data)return;
  if(off+size>g_cur->bufs[sl].size)return;
  for(k=0;k<size;k++)((BYTE*)data)[k]=g_cur->bufs[sl].data[off+k]; }
void* WINAPI glMapBuffer(DWORD target,DWORD access){ DWORD*b; int sl;
  if(!g_cur)return NULL; b=buf_binding(g_cur,target);
  if(!b||!*b)return NULL; sl=buf_slot(g_cur,*b,0);
  if(sl<0||!g_cur->bufs[sl].data||g_cur->bufs[sl].mapped)return NULL;
  g_cur->bufs[sl].mapped=1; g_cur->bufs[sl].access=(int)access;
  return g_cur->bufs[sl].data; }
int WINAPI glUnmapBuffer(DWORD target){ DWORD*b; int sl;
  if(!g_cur)return 0; b=buf_binding(g_cur,target);
  if(!b||!*b)return 0; sl=buf_slot(g_cur,*b,0);
  if(sl<0||!g_cur->bufs[sl].mapped)return 0;
  g_cur->bufs[sl].mapped=0; return 1; }
void WINAPI glGetBufferParameteriv(DWORD target,DWORD pname,int* p){
  DWORD*b; int sl; if(!p)return; *p=0; if(!g_cur)return;
  b=buf_binding(g_cur,target); if(!b||!*b)return;
  sl=buf_slot(g_cur,*b,0); if(sl<0)return;
  if(pname==0x8764)*p=g_cur->bufs[sl].size;        /* BUFFER_SIZE */
  else if(pname==0x8765)*p=g_cur->bufs[sl].usage;  /* BUFFER_USAGE */
  else if(pname==0x88BB)*p=g_cur->bufs[sl].access; /* BUFFER_ACCESS */
  else if(pname==0x88BC)*p=g_cur->bufs[sl].mapped; /* BUFFER_MAPPED */ }
void WINAPI glGetBufferPointerv(DWORD target,DWORD pname,void** p){
  DWORD*b; int sl; if(!p)return; *p=NULL; if(!g_cur)return;
  if(pname!=0x88BD)return;                          /* BUFFER_MAP_POINTER */
  b=buf_binding(g_cur,target); if(!b||!*b)return;
  sl=buf_slot(g_cur,*b,0); if(sl<0||!g_cur->bufs[sl].mapped)return;
  *p=g_cur->bufs[sl].data; }
static int va_tsize(int t){
  switch(t){ case 0x1400: case 0x1401: return 1;
    case 0x1402: case 0x1403: return 2;
    case 0x140A: return 8; default: return 4; }
}
static float va_comp(const BYTE*p,int t){
  switch(t){
    case 0x1400: return *(const signed char*)p/127.0f;
    case 0x1401: return *p/255.0f;
    case 0x1402: return *(const short*)p/32767.0f;
    case 0x1403: return *(const unsigned short*)p/65535.0f;
    case 0x1404: return (float)*(const int*)p/2147483647.0f;
    case 0x1405: return (float)*(const unsigned*)p/4294967295.0f;
    case 0x140A: return (float)*(const double*)p;
    default: return *(const float*)p;
  }
}
static float va_raw(const BYTE*p,int t){ /* position/normal: no normalization */
  switch(t){
    case 0x1400: return *(const signed char*)p;
    case 0x1401: return *p;
    case 0x1402: return *(const short*)p;
    case 0x1403: return *(const unsigned short*)p;
    case 0x1404: return (float)*(const int*)p;
    case 0x1405: return (float)*(const unsigned*)p;
    case 0x140A: return (float)*(const double*)p;
    default: return *(const float*)p;
  }
}
static const BYTE* va_base(VArr*a){
  if(a->buf){ BYTE*d=buf_data(g_cur,a->buf);
    return d?d+(unsigned long)a->ptr:(const BYTE*)a->ptr; }
  return (const BYTE*)a->ptr; }
static int va_live(VArr*a){ return a->on&&(a->buf||a->ptr); }
static const BYTE* va_elem(VArr*a,int i){
  int st=a->stride?a->stride:a->size*va_tsize(a->type);
  return va_base(a)+i*st;
}
static void array_elem(int i){
  Ctx*c=g_cur; float x=0,y=0,z=0,w=1; const BYTE*p; int k;
  float svr,svg,svb,sva,snx,sny,snz,scs,sct,scr; int compile_only;
  if(!c)return;
  compile_only=dl_skip();
  svr=c->vr;svg=c->vg;svb=c->vb;sva=c->va;
  snx=c->nx;sny=c->ny;snz=c->nz;scs=c->cs;sct=c->ct;scr=c->crr;
  if(va_live((VArr*)&c->vaNorm)){ p=va_elem((VArr*)&c->vaNorm,i);
    c->nx=va_raw(p,c->vaNorm.type);
    c->ny=va_raw(p+va_tsize(c->vaNorm.type),c->vaNorm.type);
    c->nz=va_raw(p+2*va_tsize(c->vaNorm.type),c->vaNorm.type); }
  if(va_live((VArr*)&c->vaSec)){ p=va_elem((VArr*)&c->vaSec,i);
    c->secR=va_comp(p,c->vaSec.type);
    c->secG=c->vaSec.size>1?va_comp(p+va_tsize(c->vaSec.type),c->vaSec.type):0;
    c->secB=c->vaSec.size>2?va_comp(p+2*va_tsize(c->vaSec.type),c->vaSec.type):0; }
  if(va_live((VArr*)&c->vaFog)){ p=va_elem((VArr*)&c->vaFog,i);
    c->fogCoordCur=va_raw(p,c->vaFog.type); }
  if(va_live((VArr*)&c->vaCol)){ p=va_elem((VArr*)&c->vaCol,i);
    float col[4]={0,0,0,1};
    for(k=0;k<c->vaCol.size&&k<4;k++)
      col[k]=va_comp(p+k*va_tsize(c->vaCol.type),c->vaCol.type);
    c->vr=col[0];c->vg=col[1];c->vb=col[2];c->va=col[3]; }
  { int unit; for(unit=0;unit<4;unit++){
    struct VArr_*va=unit==0?&c->vaTex:&c->uvaTex[unit-1];
    if(va_live((VArr*)va)){ float s,t2,r2;
      p=va_elem((VArr*)va,i);
      s=va_raw(p,va->type);
      t2=va->size>1?va_raw(p+va_tsize(va->type),va->type):0;
      r2=va->size>2?va_raw(p+2*va_tsize(va->type),va->type):0;
      set_texcoord(c,unit,s,t2,r2); } } }
  if(dl_recording(c)){ DCmd*dc;
    if(va_live((VArr*)&c->vaNorm)){ dc=dl_rec(DL_NORMAL);
      if(dc){dc->f[0]=c->nx;dc->f[1]=c->ny;dc->f[2]=c->nz;} }
    if(va_live((VArr*)&c->vaCol)){ dc=dl_rec(DL_COLOR);
      if(dc){dc->f[0]=c->vr;dc->f[1]=c->vg;dc->f[2]=c->vb;dc->f[3]=c->va;} }
    if(va_live((VArr*)&c->vaTex)){ dc=dl_rec(DL_TEXCOORD);
      if(dc){dc->f[0]=c->cs;dc->f[1]=c->ct;dc->f[2]=c->crr;} } }
  if(!va_live((VArr*)&c->vaPos)){
    if(compile_only){ c->vr=svr;c->vg=svg;c->vb=svb;c->va=sva;
      c->nx=snx;c->ny=sny;c->nz=snz;c->cs=scs;c->ct=sct;c->crr=scr; }
    return; }
  p=va_elem((VArr*)&c->vaPos,i);
  x=va_raw(p,c->vaPos.type);
  if(c->vaPos.size>1)y=va_raw(p+va_tsize(c->vaPos.type),c->vaPos.type);
  if(c->vaPos.size>2)z=va_raw(p+2*va_tsize(c->vaPos.type),c->vaPos.type);
  if(c->vaPos.size>3){ w=va_raw(p+3*va_tsize(c->vaPos.type),c->vaPos.type);
    if(w!=0){ x/=w;y/=w;z/=w; } }
  vert(x,y,z);
  if(compile_only){ c->vr=svr;c->vg=svg;c->vb=svb;c->va=sva;
    c->nx=snx;c->ny=sny;c->nz=snz;c->cs=scs;c->ct=sct;c->crr=scr; }
}
void WINAPI glEnableClientState(DWORD cap){ gl_wst()[86]++; /* r746 */ if(!g_cur)return;
  if(cap==0x8074)g_cur->vaPos.on=1; else if(cap==0x8075)g_cur->vaNorm.on=1;
  else if(cap==0x8076)g_cur->vaCol.on=1; else if(cap==0x845E)g_cur->vaSec.on=1;
  else if(cap==0x8457)g_cur->vaFog.on=1; else if(cap==0x8078){ if(g_cur->clientActiveTex==0)g_cur->vaTex.on=1; else g_cur->uvaTex[g_cur->clientActiveTex-1].on=1; } }
void WINAPI glDisableClientState(DWORD cap){ if(!g_cur)return;
  if(cap==0x8074)g_cur->vaPos.on=0; else if(cap==0x8075)g_cur->vaNorm.on=0;
  else if(cap==0x8076)g_cur->vaCol.on=0; else if(cap==0x845E)g_cur->vaSec.on=0;
  else if(cap==0x8457)g_cur->vaFog.on=0; else if(cap==0x8078){ if(g_cur->clientActiveTex==0)g_cur->vaTex.on=0; else g_cur->uvaTex[g_cur->clientActiveTex-1].on=0; } }
void WINAPI glVertexPointer(int size,DWORD type,int stride,const void*ptr){ gl_wst()[85]++; /* r746 */
  if(g_cur){ g_cur->vaPos.size=size;g_cur->vaPos.type=(int)type;
    g_cur->vaPos.stride=stride;g_cur->vaPos.ptr=ptr;
    g_cur->vaPos.buf=g_cur->boundArray; } }
void WINAPI glColorPointer(int size,DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaCol.size=size;g_cur->vaCol.type=(int)type;
    g_cur->vaCol.stride=stride;g_cur->vaCol.ptr=ptr;
    g_cur->vaCol.buf=g_cur->boundArray; } }
void WINAPI glTexCoordPointer(int size,DWORD type,int stride,const void*ptr){
  if(g_cur){ struct VArr_*va=g_cur->clientActiveTex==0?&g_cur->vaTex
      :&g_cur->uvaTex[g_cur->clientActiveTex-1];
    va->size=size;va->type=(int)type;va->stride=stride;va->ptr=ptr;
    va->buf=g_cur->boundArray; } }
void WINAPI glNormalPointer(DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaNorm.size=3;g_cur->vaNorm.type=(int)type;
    g_cur->vaNorm.stride=stride;g_cur->vaNorm.ptr=ptr;
    g_cur->vaNorm.buf=g_cur->boundArray; } }
void WINAPI glArrayElement(int i){ array_elem(i); }
static int va_prim_step(DWORD mode){
  return mode==1?2:(mode==4?3:(mode==7?4:1));
}
void WINAPI glDrawArrays(DWORD mode,int first,int count){ gl_wst()[36]++; /* r744 */
  int i,step; if(!g_cur||count<=0)return; step=va_prim_step(mode);
  glBegin(mode);
  for(i=0;i<count;i++){
    if(step>1&&(i%step)==0&&g_cur->nv+step>8192){ glEnd(); glBegin(mode); }
    array_elem(first+i);
  }
  glEnd();
}
static int va_index(const void*idx,DWORD type,int i){
  if(type==0x1401)return ((const BYTE*)idx)[i];
  if(type==0x1403)return ((const unsigned short*)idx)[i];
  return (int)((const unsigned*)idx)[i];
}
void WINAPI glDrawElements(DWORD mode,int count,DWORD type,const void*idx){ gl_wst()[37]++; /* r744 */
  int i,step; if(!g_cur||count<=0)return;
  if(g_cur->boundElem){ BYTE*d=buf_data(g_cur,g_cur->boundElem);
    if(!d)return; idx=d+(unsigned long)idx; }
  else if(!idx)return;
  step=va_prim_step(mode);
  glBegin(mode);
  for(i=0;i<count;i++){
    if(step>1&&(i%step)==0&&g_cur->nv+step>8192){ glEnd(); glBegin(mode); }
    array_elem(va_index(idx,type,i));
  }
  glEnd();
}
void WINAPI glDrawRangeElements(DWORD mode,unsigned start,unsigned end,
    int count,DWORD type,const void*idx){
  (void)start;(void)end; glDrawElements(mode,count,type,idx);
}
void WINAPI glInterleavedArrays(DWORD fmt,int stride,const void*ptr){
  Ctx*c=g_cur; const BYTE*b=(const BYTE*)ptr; int off=0;
  if(!c||(!ptr&&!c->boundArray))return;
  c->vaPos.on=c->vaCol.on=c->vaTex.on=c->vaNorm.on=0;
  c->vaPos.buf=c->vaCol.buf=c->vaTex.buf=c->vaNorm.buf=c->boundArray;
  /* GL_V2F 2A20 V3F 2A21 C4UB_V2F 2A22 C4UB_V3F 2A23 C3F_V3F 2A24
     N3F_V3F 2A25 C4F_N3F_V3F 2A26 T2F_V3F 2A27 T2F_C4UB_V3F 2A28
     T2F_C3F_V3F 2A29 T2F_N3F_V3F 2A2A T2F_C4F_N3F_V3F 2A2B;
     layout order: texcoord, color, normal, vertex */
  if(fmt>=0x2A27&&fmt<=0x2A2B){
    c->vaTex.on=1;c->vaTex.size=2;c->vaTex.type=0x1406;
    c->vaTex.stride=stride;c->vaTex.ptr=b+off; off+=8; }
  if(fmt==0x2A22||fmt==0x2A23||fmt==0x2A28){ c->vaCol.on=1;c->vaCol.size=4;
    c->vaCol.type=0x1401;c->vaCol.stride=stride;c->vaCol.ptr=b+off; off+=4; }
  else if(fmt==0x2A24||fmt==0x2A29){ c->vaCol.on=1;c->vaCol.size=3;
    c->vaCol.type=0x1406;c->vaCol.stride=stride;c->vaCol.ptr=b+off; off+=12; }
  else if(fmt==0x2A26||fmt==0x2A2B){ c->vaCol.on=1;c->vaCol.size=4;
    c->vaCol.type=0x1406;c->vaCol.stride=stride;c->vaCol.ptr=b+off; off+=16; }
  if(fmt==0x2A25||fmt==0x2A26||fmt==0x2A2A||fmt==0x2A2B){ c->vaNorm.on=1;
    c->vaNorm.size=3;c->vaNorm.type=0x1406;c->vaNorm.stride=stride;
    c->vaNorm.ptr=b+off; off+=12; }
  c->vaPos.on=1;c->vaPos.type=0x1406;c->vaPos.stride=stride;
  c->vaPos.size=(fmt==0x2A20||fmt==0x2A22)?2:3;
  c->vaPos.ptr=b+off;
  if(stride==0){ int total=off+c->vaPos.size*4;
    c->vaPos.stride=c->vaCol.stride=c->vaTex.stride=c->vaNorm.stride=total; }
}
void WINAPI glPushClientAttrib(DWORD mask){ Ctx*c=g_cur; (void)mask;
  if(!c||c->vaTop>=4)return;
  c->vaStack[c->vaTop][0]=c->vaPos; c->vaStack[c->vaTop][1]=c->vaCol;
  c->vaStack[c->vaTop][2]=c->vaTex; c->vaStack[c->vaTop][3]=c->vaNorm;
  c->vaTop++; }
void WINAPI glPopClientAttrib(void){ Ctx*c=g_cur;
  if(!c||c->vaTop<=0)return; c->vaTop--;
  c->vaPos=c->vaStack[c->vaTop][0]; c->vaCol=c->vaStack[c->vaTop][1];
  c->vaTex=c->vaStack[c->vaTop][2]; c->vaNorm=c->vaStack[c->vaTop][3]; }
/* ---- evaluators (GL 1.1): Bezier Map1/Map2, EvalCoord/Mesh/Point,
   MapGrid, GetMap, AUTO_NORMAL. Order clamped to MAX_EVAL_ORDER 8.
   Enabled maps generate texcoord/color/normal then vertex (vertex4
   homogeneous). Display lists record the evaluator commands; the
   generated vertices are not recorded separately. ---- */
static int eval_dim(int idx){
  static const int d[9]={3,1,2,1,4,3,4,3,4}; return d[idx]; }
static void bern(int order,float t,float*b){
  int n=order-1,i,j; float u=1-t,pu=1,pt=1;
  float cu[8],ct[8]; int comb=1;
  for(i=0;i<order;i++){ cu[i]=pu; pu*=u; ct[i]=pt; pt*=t; }
  for(i=0;i<order;i++){
    if(i==0)comb=1; else comb=comb*(n-i+1)/i;
    b[i]=(float)comb*cu[n-i]*ct[i]; }
  (void)j; }
static void bern_d(int order,float t,float*b){ /* derivative wrt t */
  int n=order-1,i; float bb[8];
  if(order<=1){ b[0]=0; return; }
  bern(order-1,t,bb);
  for(i=0;i<order;i++){
    float a=(i>0)?bb[i-1]:0, c=(i<n)?bb[i]:0;
    b[i]=(float)n*(a-c); } }
static void eval1_pt(EvalMap*m,float u,float*out){
  float b[8],t; int i,k;
  t=(m->u2!=m->u1)?(u-m->u1)/(m->u2-m->u1):0;
  bern(m->order,t,b);
  for(k=0;k<m->dim;k++){ float s=0;
    for(i=0;i<m->order;i++)s+=b[i]*m->pts[i*m->dim+k];
    out[k]=s; } }
static void eval2_pt(EvalMap*m,float u,float v,float*out){
  float bu[8],bv[8],tu,tv; int i,j,k;
  tu=(m->u2!=m->u1)?(u-m->u1)/(m->u2-m->u1):0;
  tv=(m->v2!=m->v1)?(v-m->v1)/(m->v2-m->v1):0;
  bern(m->order,tu,bu); bern(m->orderV,tv,bv);
  for(k=0;k<m->dim;k++){ float s=0;
    for(j=0;j<m->orderV;j++)for(i=0;i<m->order;i++)
      s+=bu[i]*bv[j]*m->pts[(j*m->order+i)*m->dim+k];
    out[k]=s; } }
static void eval_apply(Ctx*c,EvalMap*maps,float u,float v,int is2){
  float o[4]; int idx;
  static const int texIdx[4]={1,2,7,8};
  for(idx=0;idx<4;idx++){ EvalMap*m=&maps[texIdx[idx]];
    if(m->on&&m->order>0){ if(is2)eval2_pt(m,u,v,o); else eval1_pt(m,u,o);
      c->cs=o[0]; if(m->dim>1)c->ct=o[1]; } }
  if(maps[4].on&&maps[4].order>0){
    if(is2)eval2_pt(&maps[4],u,v,o); else eval1_pt(&maps[4],u,o);
    c->vr=o[0];c->vg=o[1];c->vb=o[2];c->va=o[3]; }
  if(maps[0].on&&maps[0].order>0){
    if(is2)eval2_pt(&maps[0],u,v,o); else eval1_pt(&maps[0],u,o);
    c->nx=o[0];c->ny=o[1];c->nz=o[2]; }
  else if(is2&&c->autoNormal&&(maps[5].on||maps[6].on)){
    EvalMap*m=maps[5].on?&maps[5]:&maps[6];
    float bu[8],bv[8],dbu[8],dbv[8],tu,tv,du[3],dv[3]; int i,j,k;
    if(m->order>0){
      tu=(m->u2!=m->u1)?(u-m->u1)/(m->u2-m->u1):0;
      tv=(m->v2!=m->v1)?(v-m->v1)/(m->v2-m->v1):0;
      bern(m->order,tu,bu); bern(m->orderV,tv,bv);
      bern_d(m->order,tu,dbu); bern_d(m->orderV,tv,dbv);
      for(k=0;k<3;k++){ du[k]=0; dv[k]=0;
        for(j=0;j<m->orderV;j++)for(i=0;i<m->order;i++){
          float p=m->pts[(j*m->order+i)*m->dim+k];
          du[k]+=dbu[i]*bv[j]*p; dv[k]+=bu[i]*dbv[j]*p; } }
      c->nx=du[1]*dv[2]-du[2]*dv[1];
      c->ny=du[2]*dv[0]-du[0]*dv[2];
      c->nz=du[0]*dv[1]-du[1]*dv[0]; } }
  if(maps[5].on&&maps[5].order>0){
    if(is2)eval2_pt(&maps[5],u,v,o); else eval1_pt(&maps[5],u,o);
    vert_w(o[0],o[1],o[2],1); }
  else if(maps[6].on&&maps[6].order>0){
    if(is2)eval2_pt(&maps[6],u,v,o); else eval1_pt(&maps[6],u,o);
    vert_w(o[0],o[1],o[2],o[3]); } }
static void map1_set(Ctx*c,DWORD target,float u1,float u2,int stride,
    int order,const float*points){
  int is2,idx,dim,i,k; EvalMap*m;
  idx=eval_cap_idx(target,&is2); if(idx<0||is2||!points)return;
  if(order<1||order>8)return;
  dim=eval_dim(idx); if(stride<dim)stride=dim;
  m=&c->map1[idx]; m->order=order; m->orderV=1; m->dim=dim;
  m->u1=u1; m->u2=u2;
  for(i=0;i<order;i++)for(k=0;k<dim;k++)
    m->pts[i*dim+k]=points[i*stride+k]; }
static void map2_set(Ctx*c,DWORD target,float u1,float u2,int ustride,
    int uorder,float v1,float v2,int vstride,int vorder,
    const float*points){
  int is2,idx,dim,i,j,k; EvalMap*m;
  idx=eval_cap_idx(target,&is2); if(idx<0||!is2||!points)return;
  if(uorder<1||uorder>8||vorder<1||vorder>8)return;
  dim=eval_dim(idx); if(ustride<dim)ustride=dim;
  m=&c->map2[idx]; m->order=uorder; m->orderV=vorder; m->dim=dim;
  m->u1=u1; m->u2=u2; m->v1=v1; m->v2=v2;
  for(j=0;j<vorder;j++)for(i=0;i<uorder;i++)for(k=0;k<dim;k++)
    m->pts[(j*uorder+i)*dim+k]=points[i*ustride+j*vstride+k]; }
void WINAPI glMap1f(DWORD target,float u1,float u2,int stride,int order,
    const float*points){
  Ctx*c=g_cur; int is2,idx;
  idx=eval_cap_idx(target,&is2);
  if(c&&!c->inEval&&idx>=0&&!is2&&points&&order>=1&&order<=8){
    DCmd*dc=dl_rec(DL_MAP1);
    if(dc){ int dim=eval_dim(idx),i,k,st=stride<dim?dim:stride;
      float tmp[32];
      for(i=0;i<order;i++)for(k=0;k<dim;k++)tmp[i*dim+k]=points[i*st+k];
      dc->i[0]=(int)target; dc->i[1]=order; dc->i[2]=dim;
      dc->f[0]=u1; dc->f[1]=u2;
      dl_copy_data(dc,tmp,order*dim*4); }
    if(dl_skip())return; }
  if(c)map1_set(c,target,u1,u2,stride,order,points); }
void WINAPI glMap1d(DWORD target,double u1,double u2,int stride,int order,
    const double*points){
  float tmp[256]; int is2,idx,dim,i,k,st;
  idx=eval_cap_idx(target,&is2); if(idx<0||is2||!points)return;
  if(order<1||order>8)return;
  dim=eval_dim(idx); st=stride<dim?dim:stride;
  for(i=0;i<order;i++)for(k=0;k<dim;k++)
    tmp[i*dim+k]=(float)points[i*st+k];
  glMap1f(target,(float)u1,(float)u2,dim,order,tmp); }
void WINAPI glMap2f(DWORD target,float u1,float u2,int ustride,int uorder,
    float v1,float v2,int vstride,int vorder,const float*points){
  Ctx*c=g_cur; int is2,idx;
  idx=eval_cap_idx(target,&is2);
  if(c&&!c->inEval&&idx>=0&&is2&&points&&uorder>=1&&uorder<=8&&
     vorder>=1&&vorder<=8){
    DCmd*dc=dl_rec(DL_MAP2);
    if(dc){ int dim=eval_dim(idx),i,j,k,us=ustride<dim?dim:ustride;
      float tmp[256];
      for(j=0;j<vorder;j++)for(i=0;i<uorder;i++)for(k=0;k<dim;k++)
        tmp[(j*uorder+i)*dim+k]=points[i*us+j*vstride+k];
      dc->i[0]=(int)target; dc->i[1]=uorder; dc->i[2]=vorder;
      dc->i[3]=dim; dc->f[0]=u1; dc->f[1]=u2; dc->f[2]=v1; dc->f[3]=v2;
      dl_copy_data(dc,tmp,uorder*vorder*dim*4); }
    if(dl_skip())return; }
  if(c)map2_set(c,target,u1,u2,ustride,uorder,v1,v2,vstride,vorder,points); }
void WINAPI glMap2d(DWORD target,double u1,double u2,int ustride,int uorder,
    double v1,double v2,int vstride,int vorder,const double*points){
  float tmp[256]; int is2,idx,dim,i,j,k,us;
  idx=eval_cap_idx(target,&is2); if(idx<0||!is2||!points)return;
  if(uorder<1||uorder>8||vorder<1||vorder>8)return;
  dim=eval_dim(idx); us=ustride<dim?dim:ustride;
  for(j=0;j<vorder;j++)for(i=0;i<uorder;i++)for(k=0;k<dim;k++)
    tmp[(j*uorder+i)*dim+k]=(float)points[i*us+j*vstride+k];
  glMap2f(target,(float)u1,(float)u2,dim,uorder,(float)v1,(float)v2,
    dim*uorder,vorder,tmp); }
void WINAPI glMapGrid1f(int n,float u1,float u2){
  Ctx*c=g_cur;
  if(c&&!c->inEval){ DCmd*dc=dl_rec(DL_MAPGRID1);
    if(dc){ dc->i[0]=n; dc->f[0]=u1; dc->f[1]=u2; }
    if(dl_skip())return; }
  if(c&&n>0){ c->grid1n=n; c->grid1u1=u1; c->grid1u2=u2; } }
void WINAPI glMapGrid1d(int n,double u1,double u2){
  glMapGrid1f(n,(float)u1,(float)u2); }
void WINAPI glMapGrid2f(int nu,float u1,float u2,int nv,float v1,float v2){
  Ctx*c=g_cur;
  if(c&&!c->inEval){ DCmd*dc=dl_rec(DL_MAPGRID2);
    if(dc){ dc->i[0]=nu; dc->i[1]=nv; dc->f[0]=u1; dc->f[1]=u2;
      dc->f[2]=v1; dc->f[3]=v2; }
    if(dl_skip())return; }
  if(c&&nu>0&&nv>0){ c->grid2nu=nu; c->grid2u1=u1; c->grid2u2=u2;
    c->grid2nv=nv; c->grid2v1=v1; c->grid2v2=v2; } }
void WINAPI glMapGrid2d(int nu,double u1,double u2,int nv,double v1,double v2){
  glMapGrid2f(nu,(float)u1,(float)u2,nv,(float)v1,(float)v2); }
void WINAPI glEvalCoord1f(float u){
  Ctx*c=g_cur; if(!c)return;
  if(!c->inEval){ DCmd*dc=dl_rec(DL_EVALCOORD1);
    if(dc)dc->f[0]=u; if(dl_skip())return; }
  c->inEval++; eval_apply(c,c->map1,u,0,0); c->inEval--; }
void WINAPI glEvalCoord1d(double u){ glEvalCoord1f((float)u); }
void WINAPI glEvalCoord1fv(const float*v){ if(v)glEvalCoord1f(v[0]); }
void WINAPI glEvalCoord1dv(const double*v){ if(v)glEvalCoord1f((float)v[0]); }
void WINAPI glEvalCoord2f(float u,float v){
  Ctx*c=g_cur; if(!c)return;
  if(!c->inEval){ DCmd*dc=dl_rec(DL_EVALCOORD2);
    if(dc){ dc->f[0]=u; dc->f[1]=v; } if(dl_skip())return; }
  c->inEval++; eval_apply(c,c->map2,u,v,1); c->inEval--; }
void WINAPI glEvalCoord2d(double u,double v){
  glEvalCoord2f((float)u,(float)v); }
void WINAPI glEvalCoord2fv(const float*v){ if(v)glEvalCoord2f(v[0],v[1]); }
void WINAPI glEvalCoord2dv(const double*v){
  if(v)glEvalCoord2f((float)v[0],(float)v[1]); }
static float grid1_u(Ctx*c,int i){
  return c->grid1u1+(c->grid1u2-c->grid1u1)*(float)i/(float)c->grid1n; }
static float grid2_u(Ctx*c,int i){
  return c->grid2u1+(c->grid2u2-c->grid2u1)*(float)i/(float)c->grid2nu; }
static float grid2_v(Ctx*c,int j){
  return c->grid2v1+(c->grid2v2-c->grid2v1)*(float)j/(float)c->grid2nv; }
void WINAPI glEvalPoint1(int i){
  Ctx*c=g_cur; if(!c)return;
  if(!c->inEval){ DCmd*dc=dl_rec(DL_EVALPOINT1);
    if(dc)dc->i[0]=i; if(dl_skip())return; }
  c->inEval++; eval_apply(c,c->map1,grid1_u(c,i),0,0); c->inEval--; }
void WINAPI glEvalPoint2(int i,int j){
  Ctx*c=g_cur; if(!c)return;
  if(!c->inEval){ DCmd*dc=dl_rec(DL_EVALPOINT2);
    if(dc){ dc->i[0]=i; dc->i[1]=j; } if(dl_skip())return; }
  c->inEval++; eval_apply(c,c->map2,grid2_u(c,i),grid2_v(c,j),1);
  c->inEval--; }
void WINAPI glEvalMesh1(DWORD mode,int i1,int i2){
  Ctx*c=g_cur; int i; if(!c)return;
  if(!c->inEval){ DCmd*dc=dl_rec(DL_EVALMESH1);
    if(dc){ dc->i[0]=(int)mode; dc->i[1]=i1; dc->i[2]=i2; }
    if(dl_skip())return; }
  c->inEval++;
  glBegin(mode==0x1B00?0:3); /* POINT / LINE->line strip */
  for(i=i1;i<=i2;i++)eval_apply(c,c->map1,grid1_u(c,i),0,0);
  glEnd();
  c->inEval--; }
void WINAPI glEvalMesh2(DWORD mode,int i1,int i2,int j1,int j2){
  Ctx*c=g_cur; int i,j; if(!c)return;
  if(!c->inEval){ DCmd*dc=dl_rec(DL_EVALMESH2);
    if(dc){ dc->i[0]=(int)mode; dc->i[1]=i1; dc->i[2]=i2;
      dc->f[0]=(float)j1; dc->f[1]=(float)j2; }
    if(dl_skip())return; }
  c->inEval++;
  if(mode==0x1B00){ /* POINT */
    glBegin(0);
    for(j=j1;j<=j2;j++)for(i=i1;i<=i2;i++)
      eval_apply(c,c->map2,grid2_u(c,i),grid2_v(c,j),1);
    glEnd(); }
  else if(mode==0x1B01){ /* LINE: row + column strips */
    for(j=j1;j<=j2;j++){ glBegin(3);
      for(i=i1;i<=i2;i++)eval_apply(c,c->map2,grid2_u(c,i),grid2_v(c,j),1);
      glEnd(); }
    for(i=i1;i<=i2;i++){ glBegin(3);
      for(j=j1;j<=j2;j++)eval_apply(c,c->map2,grid2_u(c,i),grid2_v(c,j),1);
      glEnd(); } }
  else { /* FILL: quad strips between rows */
    for(j=j1;j<j2;j++){ glBegin(8); /* quad strip: see glEnd mode 8 */
      for(i=i1;i<=i2;i++){
        eval_apply(c,c->map2,grid2_u(c,i),grid2_v(c,j),1);
        eval_apply(c,c->map2,grid2_u(c,i),grid2_v(c,j+1),1); }
      glEnd(); } }
  c->inEval--; }
static EvalMap* getmap_find(Ctx*c,DWORD target){
  int is2,idx=eval_cap_idx(target,&is2);
  if(idx<0)return NULL;
  return is2?&c->map2[idx]:&c->map1[idx]; }
void WINAPI glGetMapfv(DWORD target,DWORD query,float*v){
  Ctx*c=g_cur; EvalMap*m; int i,n,is2;
  if(!c||!v)return; m=getmap_find(c,target); if(!m)return;
  eval_cap_idx(target,&is2);
  if(query==0x0A00){ n=m->order*(is2?m->orderV:1)*m->dim;
    for(i=0;i<n;i++)v[i]=m->pts[i]; }
  else if(query==0x0A01){ v[0]=(float)m->order;
    if(is2)v[1]=(float)m->orderV; }
  else if(query==0x0A02){ v[0]=m->u1; v[1]=m->u2;
    if(is2){ v[2]=m->v1; v[3]=m->v2; } } }
void WINAPI glGetMapdv(DWORD target,DWORD query,double*v){
  float t[256]; int i,n=4,is2; Ctx*c=g_cur; EvalMap*m;
  if(!c||!v)return; m=getmap_find(c,target); if(!m)return;
  eval_cap_idx(target,&is2);
  glGetMapfv(target,query,t);
  if(query==0x0A00)n=m->order*(is2?m->orderV:1)*m->dim;
  else if(query==0x0A01)n=is2?2:1;
  else if(query==0x0A02)n=is2?4:2;
  for(i=0;i<n;i++)v[i]=t[i]; }
void WINAPI glGetMapiv(DWORD target,DWORD query,int*v){
  float t[256]; int i,n=4,is2; Ctx*c=g_cur; EvalMap*m;
  if(!c||!v)return; m=getmap_find(c,target); if(!m)return;
  eval_cap_idx(target,&is2);
  glGetMapfv(target,query,t);
  if(query==0x0A00)n=m->order*(is2?m->orderV:1)*m->dim;
  else if(query==0x0A01)n=is2?2:1;
  else if(query==0x0A02)n=is2?4:2;
  for(i=0;i<n;i++)v[i]=(int)t[i]; }

/* ---- GL 1.1 type variants: forward to the float core so display
   list recording, scaling and state stay single-sourced. Signed
   integer colors/normals map by 2^(b-1)-1, unsigned by 2^b-1.
   TexCoord r/q and color-index rendering have no backing store
   (2D textures, RGBA framebuffer): s/t and the index value are
   kept, r/q dropped. TexGen state is stored/queryable; coord
   generation itself is not applied yet. */
static float cn_b(signed char v){ return v/127.0f; }
static float cn_s(short v){ return v/32767.0f; }
static float cn_i(int v){ return v/2147483647.0f; }
static float cn_us(unsigned short v){ return v/65535.0f; }
static float cn_ui(unsigned int v){ return v/4294967295.0f; }
void WINAPI glColor3b(signed char r,signed char g,signed char b){ glColor3f(cn_b(r),cn_b(g),cn_b(b)); }
void WINAPI glColor4b(signed char r,signed char g,signed char b,signed char a){ glColor4f(cn_b(r),cn_b(g),cn_b(b),cn_b(a)); }
void WINAPI glColor3s(short r,short g,short b){ glColor3f(cn_s(r),cn_s(g),cn_s(b)); }
void WINAPI glColor4s(short r,short g,short b,short a){ glColor4f(cn_s(r),cn_s(g),cn_s(b),cn_s(a)); }
void WINAPI glColor3i(int r,int g,int b){ glColor3f(cn_i(r),cn_i(g),cn_i(b)); }
void WINAPI glColor4i(int r,int g,int b,int a){ glColor4f(cn_i(r),cn_i(g),cn_i(b),cn_i(a)); }
void WINAPI glColor3us(unsigned short r,unsigned short g,unsigned short b){ glColor3f(cn_us(r),cn_us(g),cn_us(b)); }
void WINAPI glColor4us(unsigned short r,unsigned short g,unsigned short b,unsigned short a){ glColor4f(cn_us(r),cn_us(g),cn_us(b),cn_us(a)); }
void WINAPI glColor3ui(unsigned int r,unsigned int g,unsigned int b){ glColor3f(cn_ui(r),cn_ui(g),cn_ui(b)); }
void WINAPI glColor4ui(unsigned int r,unsigned int g,unsigned int b,unsigned int a){ glColor4f(cn_ui(r),cn_ui(g),cn_ui(b),cn_ui(a)); }
void WINAPI glColor3d(double r,double g,double b){ glColor3f((float)r,(float)g,(float)b); }
void WINAPI glColor4d(double r,double g,double b,double a){ glColor4f((float)r,(float)g,(float)b,(float)a); }
void WINAPI glColor3bv(const signed char*v){ if(v)glColor3b(v[0],v[1],v[2]); }
void WINAPI glColor4bv(const signed char*v){ if(v)glColor4b(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3sv(const short*v){ if(v)glColor3s(v[0],v[1],v[2]); }
void WINAPI glColor4sv(const short*v){ if(v)glColor4s(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3iv(const int*v){ if(v)glColor3i(v[0],v[1],v[2]); }
void WINAPI glColor4iv(const int*v){ if(v)glColor4i(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3ubv(const BYTE*v){ if(v)glColor3ub(v[0],v[1],v[2]); }
void WINAPI glColor4ubv(const BYTE*v){ if(v)glColor4ub(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3usv(const unsigned short*v){ if(v)glColor3us(v[0],v[1],v[2]); }
void WINAPI glColor4usv(const unsigned short*v){ if(v)glColor4us(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3uiv(const unsigned int*v){ if(v)glColor3ui(v[0],v[1],v[2]); }
void WINAPI glColor4uiv(const unsigned int*v){ if(v)glColor4ui(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3fv(const float*v){ if(v)glColor3f(v[0],v[1],v[2]); }
void WINAPI glColor4fv(const float*v){ if(v)glColor4f(v[0],v[1],v[2],v[3]); }
void WINAPI glColor3dv(const double*v){ if(v)glColor3d(v[0],v[1],v[2]); }
void WINAPI glColor4dv(const double*v){ if(v)glColor4d(v[0],v[1],v[2],v[3]); }
void WINAPI glVertex2s(short x,short y){ vert(x,y,0); }
void WINAPI glVertex3s(short x,short y,short z){ vert(x,y,z); }
void WINAPI glVertex4f(float x,float y,float z,float w){ vert_w(x,y,z,w); }
void WINAPI glVertex4d(double x,double y,double z,double w){ vert_w((float)x,(float)y,(float)z,(float)w); }
void WINAPI glVertex4i(int x,int y,int z,int w){ vert_w((float)x,(float)y,(float)z,(float)w); }
void WINAPI glVertex4s(short x,short y,short z,short w){ vert_w(x,y,z,w); }
void WINAPI glVertex2fv(const float*v){ const FwWord*u=(const FwWord*)v; if(u)FASTV(u[0],u[1],0,0x3F800000u); if(v)vert(v[0],v[1],0); }
void WINAPI glVertex3fv(const float*v){ const FwWord*u=(const FwWord*)v; if(u)FASTV(u[0],u[1],u[2],0x3F800000u); if(v)vert(v[0],v[1],v[2]); }
void WINAPI glVertex4fv(const float*v){ if(v)vert_w(v[0],v[1],v[2],v[3]); }
void WINAPI glVertex2iv(const int*v){ if(v)vert((float)v[0],(float)v[1],0); }
void WINAPI glVertex3iv(const int*v){ if(v)vert((float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glVertex4iv(const int*v){ if(v)vert_w((float)v[0],(float)v[1],(float)v[2],(float)v[3]); }
void WINAPI glVertex2sv(const short*v){ if(v)vert(v[0],v[1],0); }
void WINAPI glVertex3sv(const short*v){ if(v)vert(v[0],v[1],v[2]); }
void WINAPI glVertex4sv(const short*v){ if(v)vert_w(v[0],v[1],v[2],v[3]); }
void WINAPI glVertex2dv(const double*v){ if(v)vert((float)v[0],(float)v[1],0); }
void WINAPI glVertex3dv(const double*v){ if(v)vert((float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glVertex4dv(const double*v){ if(v)vert_w((float)v[0],(float)v[1],(float)v[2],(float)v[3]); }
void WINAPI glTexCoord1f(float s){ glTexCoord2f(s,0); }
void WINAPI glTexCoord1d(double s){ glTexCoord2f((float)s,0); }
void WINAPI glTexCoord1i(int s){ glTexCoord2f((float)s,0); }
void WINAPI glTexCoord1s(short s){ glTexCoord2f(s,0); }
void WINAPI glTexCoord2i(int s,int t){ glTexCoord2f((float)s,(float)t); }
void WINAPI glTexCoord2s(short s,short t){ glTexCoord2f(s,t); }
void WINAPI glTexCoord3f(float s,float t,float r){ DCmd*dc=dl_rec(DL_TEXCOORD); if(dc){dc->f[0]=s;dc->f[1]=t;dc->f[2]=r;} if(dl_skip())return; if(g_cur)set_texcoord(g_cur,g_cur->activeTex,s,t,r); }
void WINAPI glTexCoord3d(double s,double t,double r){ glTexCoord3f((float)s,(float)t,(float)r); }
void WINAPI glTexCoord3i(int s,int t,int r){ glTexCoord3f((float)s,(float)t,(float)r); }
void WINAPI glTexCoord3s(short s,short t,short r){ glTexCoord3f(s,t,r); }
void WINAPI glTexCoord4f(float s,float t,float r,float q){ (void)q; glTexCoord3f(s,t,r); }
void WINAPI glTexCoord4d(double s,double t,double r,double q){ (void)q; glTexCoord3f((float)s,(float)t,(float)r); }
void WINAPI glTexCoord4i(int s,int t,int r,int q){ (void)q; glTexCoord3f((float)s,(float)t,(float)r); }
void WINAPI glTexCoord4s(short s,short t,short r,short q){ (void)q; glTexCoord3f(s,t,r); }
void WINAPI glTexCoord1fv(const float*v){ if(v)glTexCoord1f(v[0]); }
void WINAPI glTexCoord2fv(const float*v){ if(v)glTexCoord2f(v[0],v[1]); }
void WINAPI glTexCoord3fv(const float*v){ if(v)glTexCoord3f(v[0],v[1],v[2]); }
void WINAPI glTexCoord4fv(const float*v){ if(v)glTexCoord4f(v[0],v[1],v[2],v[3]); }
void WINAPI glTexCoord1dv(const double*v){ if(v)glTexCoord1d(v[0]); }
void WINAPI glTexCoord2dv(const double*v){ if(v)glTexCoord2d(v[0],v[1]); }
void WINAPI glTexCoord3dv(const double*v){ if(v)glTexCoord3d(v[0],v[1],v[2]); }
void WINAPI glTexCoord4dv(const double*v){ if(v)glTexCoord4d(v[0],v[1],v[2],v[3]); }
void WINAPI glTexCoord1iv(const int*v){ if(v)glTexCoord1i(v[0]); }
void WINAPI glTexCoord2iv(const int*v){ if(v)glTexCoord2i(v[0],v[1]); }
void WINAPI glTexCoord3iv(const int*v){ if(v)glTexCoord3i(v[0],v[1],v[2]); }
void WINAPI glTexCoord4iv(const int*v){ if(v)glTexCoord4i(v[0],v[1],v[2],v[3]); }
void WINAPI glTexCoord1sv(const short*v){ if(v)glTexCoord1s(v[0]); }
void WINAPI glTexCoord2sv(const short*v){ if(v)glTexCoord2s(v[0],v[1]); }
void WINAPI glTexCoord3sv(const short*v){ if(v)glTexCoord3s(v[0],v[1],v[2]); }
void WINAPI glTexCoord4sv(const short*v){ if(v)glTexCoord4s(v[0],v[1],v[2],v[3]); }
void WINAPI glNormal3b(signed char x,signed char y,signed char z){ glNormal3f(cn_b(x),cn_b(y),cn_b(z)); }
void WINAPI glNormal3s(short x,short y,short z){ glNormal3f(cn_s(x),cn_s(y),cn_s(z)); }
void WINAPI glNormal3i(int x,int y,int z){ glNormal3f(cn_i(x),cn_i(y),cn_i(z)); }
void WINAPI glNormal3bv(const signed char*v){ if(v)glNormal3b(v[0],v[1],v[2]); }
void WINAPI glNormal3sv(const short*v){ if(v)glNormal3s(v[0],v[1],v[2]); }
void WINAPI glNormal3iv(const int*v){ if(v)glNormal3i(v[0],v[1],v[2]); }
void WINAPI glNormal3fv(const float*v){ if(v)glNormal3f(v[0],v[1],v[2]); }
void WINAPI glNormal3dv(const double*v){ if(v)glNormal3d(v[0],v[1],v[2]); }
void WINAPI glIndexf(float v){ DCmd*dc=dl_rec(DL_INDEX);
  if(dc)dc->f[0]=v; if(dl_skip())return; if(g_cur)g_cur->curIndex=v; }
void WINAPI glIndexd(double v){ glIndexf((float)v); }
void WINAPI glIndexi(int v){ glIndexf((float)v); }
void WINAPI glIndexs(short v){ glIndexf(v); }
void WINAPI glIndexub(BYTE v){ glIndexf(v); }
void WINAPI glIndexfv(const float*v){ if(v)glIndexf(v[0]); }
void WINAPI glIndexdv(const double*v){ if(v)glIndexd(v[0]); }
void WINAPI glIndexiv(const int*v){ if(v)glIndexi(v[0]); }
void WINAPI glIndexsv(const short*v){ if(v)glIndexs(v[0]); }
void WINAPI glIndexubv(const BYTE*v){ if(v)glIndexub(v[0]); }
void WINAPI glClearIndex(float v){ DCmd*dc=dl_rec(DL_CLEARINDEX);
  if(dc)dc->f[0]=v; if(dl_skip())return; if(g_cur)g_cur->clearIndex=v; }
void WINAPI glRasterPos2sv(const short*v){ if(v)glRasterPos4f(v[0],v[1],0,1); }
void WINAPI glRasterPos3sv(const short*v){ if(v)glRasterPos4f(v[0],v[1],v[2],1); }
void WINAPI glRasterPos4sv(const short*v){ if(v)glRasterPos4f(v[0],v[1],v[2],v[3]); }
void WINAPI glLoadMatrixd(const double*m){ float f[16]; int i;
  if(!m)return; for(i=0;i<16;i++)f[i]=(float)m[i]; glLoadMatrixf(f); }
void WINAPI glLoadTransposeMatrixf(const float*m){ float f[16]; int i,j;
  if(!m)return;
  for(i=0;i<4;i++)for(j=0;j<4;j++)f[i*4+j]=m[j*4+i];
  glLoadMatrixf(f); }
void WINAPI glMultTransposeMatrixf(const float*m){ float f[16]; int i,j;
  if(!m)return;
  for(i=0;i<4;i++)for(j=0;j<4;j++)f[i*4+j]=m[j*4+i];
  glMultMatrixf(f); }
void WINAPI glLoadTransposeMatrixd(const double*m){ float f[16]; int i,j;
  if(!m)return;
  for(i=0;i<4;i++)for(j=0;j<4;j++)f[i*4+j]=(float)m[j*4+i];
  glLoadMatrixf(f); }
void WINAPI glMultTransposeMatrixd(const double*m){ float f[16]; int i,j;
  if(!m)return;
  for(i=0;i<4;i++)for(j=0;j<4;j++)f[i*4+j]=(float)m[j*4+i];
  glMultMatrixf(f); }

/* ---- GL 1.4: blend separate, secondary color, fog coord,
   window pos, point parameters, multi draw ---- */
void WINAPI glBlendFuncSeparate(DWORD sr,DWORD dr,DWORD sa,DWORD da){
  if(dl_skip())return;
  if(g_cur){ g_cur->blendSrc=(int)sr; g_cur->blendDst=(int)dr;
    g_cur->blendSrcA=(int)sa; g_cur->blendDstA=(int)da; } }
static float sec_clamp(float v){ return v<0?0:(v>1?1:v); }
static void sec_set(float r,float g,float b){
  if(dl_skip())return;
  if(g_cur){ g_cur->secR=sec_clamp(r); g_cur->secG=sec_clamp(g);
    g_cur->secB=sec_clamp(b); } }
void WINAPI glSecondaryColor3f(float r,float g,float b){ sec_set(r,g,b); }
void WINAPI glSecondaryColor3d(double r,double g,double b){
  sec_set((float)r,(float)g,(float)b); }
void WINAPI glSecondaryColor3ub(BYTE r,BYTE g,BYTE b){
  sec_set(r/255.0f,g/255.0f,b/255.0f); }
void WINAPI glSecondaryColor3us(unsigned short r,unsigned short g,
    unsigned short b){ sec_set(r/65535.0f,g/65535.0f,b/65535.0f); }
void WINAPI glSecondaryColor3ui(unsigned r,unsigned g,unsigned b){
  sec_set(r/4294967295.0f,g/4294967295.0f,b/4294967295.0f); }
void WINAPI glSecondaryColor3b(signed char r,signed char g,signed char b){
  sec_set(r/127.0f,g/127.0f,b/127.0f); }
void WINAPI glSecondaryColor3s(short r,short g,short b){
  sec_set(r/32767.0f,g/32767.0f,b/32767.0f); }
void WINAPI glSecondaryColor3i(int r,int g,int b){
  sec_set(r/2147483647.0f,g/2147483647.0f,b/2147483647.0f); }
void WINAPI glSecondaryColor3fv(const float*v){ if(v)sec_set(v[0],v[1],v[2]); }
void WINAPI glSecondaryColor3dv(const double*v){
  if(v)sec_set((float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glSecondaryColor3ubv(const BYTE*v){
  if(v)glSecondaryColor3ub(v[0],v[1],v[2]); }
void WINAPI glSecondaryColor3usv(const unsigned short*v){
  if(v)glSecondaryColor3us(v[0],v[1],v[2]); }
void WINAPI glSecondaryColor3uiv(const unsigned*v){
  if(v)glSecondaryColor3ui(v[0],v[1],v[2]); }
void WINAPI glSecondaryColor3bv(const signed char*v){
  if(v)glSecondaryColor3b(v[0],v[1],v[2]); }
void WINAPI glSecondaryColor3sv(const short*v){
  if(v)glSecondaryColor3s(v[0],v[1],v[2]); }
void WINAPI glSecondaryColor3iv(const int*v){
  if(v)glSecondaryColor3i(v[0],v[1],v[2]); }
void WINAPI glFogCoordf(float v){ if(!dl_skip()&&g_cur)g_cur->fogCoordCur=v; }
void WINAPI glFogCoordd(double v){
  if(!dl_skip()&&g_cur)g_cur->fogCoordCur=(float)v; }
void WINAPI glFogCoordfv(const float*v){ if(v)glFogCoordf(v[0]); }
void WINAPI glFogCoorddv(const double*v){ if(v)glFogCoordd(v[0]); }
static void window_pos(float x,float y,float z){
  if(dl_skip()||!g_cur)return;
  g_cur->rpX=x; g_cur->rpY=y; g_cur->rpZ=z; g_cur->rpW=1;
  g_cur->rpValid=1;
  g_cur->rpR=g_cur->vr; g_cur->rpG=g_cur->vg;
  g_cur->rpB=g_cur->vb; g_cur->rpA=g_cur->va; }
void WINAPI glWindowPos2f(float x,float y){ window_pos(x,y,0); }
void WINAPI glWindowPos2d(double x,double y){
  window_pos((float)x,(float)y,0); }
void WINAPI glWindowPos2i(int x,int y){ window_pos((float)x,(float)y,0); }
void WINAPI glWindowPos2s(short x,short y){ window_pos(x,y,0); }
void WINAPI glWindowPos3f(float x,float y,float z){ window_pos(x,y,z); }
void WINAPI glWindowPos3d(double x,double y,double z){
  window_pos((float)x,(float)y,(float)z); }
void WINAPI glWindowPos3i(int x,int y,int z){
  window_pos((float)x,(float)y,(float)z); }
void WINAPI glWindowPos3s(short x,short y,short z){ window_pos(x,y,z); }
void WINAPI glWindowPos2fv(const float*v){ if(v)window_pos(v[0],v[1],0); }
void WINAPI glWindowPos2dv(const double*v){
  if(v)window_pos((float)v[0],(float)v[1],0); }
void WINAPI glWindowPos2iv(const int*v){
  if(v)window_pos((float)v[0],(float)v[1],0); }
void WINAPI glWindowPos2sv(const short*v){ if(v)window_pos(v[0],v[1],0); }
void WINAPI glWindowPos3fv(const float*v){ if(v)window_pos(v[0],v[1],v[2]); }
void WINAPI glWindowPos3dv(const double*v){
  if(v)window_pos((float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glWindowPos3iv(const int*v){
  if(v)window_pos((float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glWindowPos3sv(const short*v){ if(v)window_pos(v[0],v[1],v[2]); }
void WINAPI glPointParameterf(DWORD p,float v){
  if(dl_skip()||!g_cur)return;
  if(p==0x8126)g_cur->pointMin=v<0?0:v;
  else if(p==0x8127)g_cur->pointMax=v<0?0:v;
  else if(p==0x8128)g_cur->pointFade=v; }
void WINAPI glPointParameteri(DWORD p,int v){
  glPointParameterf(p,(float)v); }
void WINAPI glPointParameterfv(DWORD p,const float*v){
  if(!v||dl_skip()||!g_cur)return;
  if(p==0x8129){ g_cur->pointAtt[0]=v[0]; g_cur->pointAtt[1]=v[1];
    g_cur->pointAtt[2]=v[2]; }
  else glPointParameterf(p,v[0]); }
void WINAPI glPointParameteriv(DWORD p,const int*v){
  if(!v||dl_skip()||!g_cur)return;
  if(p==0x8129){ g_cur->pointAtt[0]=(float)v[0];
    g_cur->pointAtt[1]=(float)v[1]; g_cur->pointAtt[2]=(float)v[2]; }
  else glPointParameterf(p,(float)v[0]); }
void WINAPI glSecondaryColorPointer(int size,DWORD type,int stride,
    const void*ptr){ if(g_cur){ g_cur->vaSec.size=size;
  g_cur->vaSec.type=(int)type; g_cur->vaSec.stride=stride;
  g_cur->vaSec.ptr=ptr; g_cur->vaSec.buf=g_cur->boundArray; } }
void WINAPI glFogCoordPointer(DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaFog.size=1; g_cur->vaFog.type=(int)type;
    g_cur->vaFog.stride=stride; g_cur->vaFog.ptr=ptr;
  g_cur->vaFog.buf=g_cur->boundArray; } }
void WINAPI glMultiDrawArrays(DWORD mode,const int*first,
    const int*count,int primcount){ int i;
  if(!first||!count)return;
  for(i=0;i<primcount;i++)glDrawArrays(mode,first[i],count[i]); }
void WINAPI glMultiDrawElements(DWORD mode,const int*count,DWORD type,
    const void*const*indices,int primcount){ int i;
  if(!count||!indices)return;
  for(i=0;i<primcount;i++)
    glDrawElements(mode,count[i],type,indices[i]); }
void WINAPI glSampleCoverage(float v,int invert){
  if(!g_cur)return;
  g_cur->sampleCoverage=v<0?0:(v>1?1:v);
  g_cur->sampleCoverageInvert=invert!=0; }
void WINAPI glMultMatrixd(const double*m){ float f[16]; int i;
  if(!m)return; for(i=0;i<16;i++)f[i]=(float)m[i]; glMultMatrixf(f); }
void WINAPI glLightiv(DWORD l,DWORD p,const int*v){ float f[4]; int i,n;
  if(!v)return; n=(p>=0x1205)?1:(p==0x1204?3:4);
  for(i=0;i<n;i++)f[i]=(float)v[i]; glLightfv(l,p,f); }
void WINAPI glLightModeli(DWORD p,int v){ float f=(float)v; glLightModelfv(p,&f); }
void WINAPI glLightModeliv(DWORD p,const int*v){ float f[4]; int i,n;
  if(!v)return; n=(p==0x0B53)?4:1;
  for(i=0;i<n;i++)f[i]=(float)v[i]; glLightModelfv(p,f); }
void WINAPI glMateriali(DWORD face,DWORD p,int v){ float f=(float)v; glMaterialfv(face,p,&f); }
void WINAPI glMaterialiv(DWORD face,DWORD p,const int*v){ float f[4]; int i,n;
  if(!v)return; n=(p==0x1601)?1:4;
  for(i=0;i<n;i++)f[i]=(float)v[i]; glMaterialfv(face,p,f); }
void WINAPI glTexParameteriv(DWORD t,DWORD n,const int*v){ if(v)glTexParameteri(t,n,v[0]); }
void WINAPI glTexParameterfv(DWORD t,DWORD n,const float*v){ Tex*tx; int i;
  if(!v)return;
  if(n==0x1004&&g_cur){ tx=tex_bound_for(g_cur,t);
    if(tx)for(i=0;i<4;i++)tx->border[i]=v[i]; return; }
  glTexParameteri(t,n,(int)v[0]); }
void WINAPI glTexEnvf(DWORD t,DWORD n,float v){
  if(g_cur&&n==0x8501){ /* TEXTURE_LOD_BIAS */
    DCmd*dc=dl_rec(DL_TEXENVI);
    if(dc){dc->i[0]=(int)t;dc->i[1]=(int)n;dc->i[2]=(int)v;}
    if(dl_skip())return;
    g_cur->lodBias[g_cur->activeTex]=v; return; }
  if(g_cur&&(n==0x8573||n==0x0D1C)){
    DCmd*dc=dl_rec(DL_TEXENVI);
    if(dc){dc->i[0]=(int)t;dc->i[1]=(int)n;dc->i[2]=(int)v;}
    if(dl_skip())return;
    if(n==0x8573)g_cur->combRgbScale[g_cur->activeTex]=v;
    else g_cur->combAlphaScale[g_cur->activeTex]=v; return; }
  glTexEnvi(t,n,(int)v); }
void WINAPI glTexEnviv(DWORD t,DWORD n,const int*v){ if(v)glTexEnvi(t,n,v[0]); }
void WINAPI glTexEnvfv(DWORD t,DWORD n,const float*v){
  DCmd*dc=v?dl_rec(DL_TEXENVFV):NULL; int i;
  if(dc){ dc->i[0]=(int)t; dc->i[1]=(int)n;
    for(i=0;i<4;i++)dc->f[i]=v[i]; }
  if(dl_skip())return; (void)t; if(!g_cur||!v)return;
  if(n==0x2200){ if(g_cur->activeTex==0)g_cur->texEnvMode=(int)v[0];
    else g_cur->utexEnvMode[g_cur->activeTex-1]=(int)v[0]; }
  else if(n==0x2201)for(i=0;i<4;i++)
    (g_cur->activeTex==0?g_cur->texEnvColor
      :g_cur->utexEnvColor[g_cur->activeTex-1])[i]=v[i];
  else if(n==0x8501)g_cur->lodBias[g_cur->activeTex]=v[0];
  else if(n==0x8573)g_cur->combRgbScale[g_cur->activeTex]=v[0];
  else if(n==0x0D1C)g_cur->combAlphaScale[g_cur->activeTex]=v[0];
  else { int u2=g_cur->activeTex;
    if(n==0x8571)g_cur->combRgb[u2]=(int)v[0];
    else if(n==0x8572)g_cur->combAlpha[u2]=(int)v[0];
    else if(n>=0x8580&&n<=0x8582)g_cur->combSrcRgb[u2][n-0x8580]=(int)v[0];
    else if(n>=0x8588&&n<=0x858A)g_cur->combSrcAlpha[u2][n-0x8588]=(int)v[0];
    else if(n>=0x8590&&n<=0x8592)g_cur->combOpRgb[u2][n-0x8590]=(int)v[0];
    else if(n>=0x8598&&n<=0x859A)g_cur->combOpAlpha[u2][n-0x8598]=(int)v[0]; } }
static int texgen_coord(DWORD coord){
  return (coord>=0x2000&&coord<=0x2003)?(int)(coord-0x2000):-1; }
void WINAPI glTexGeni(DWORD coord,DWORD n,int v){
  DCmd*dc=dl_rec(DL_TEXGENI); int k=texgen_coord(coord);
  if(dc){ dc->i[0]=(int)coord; dc->i[1]=(int)n; dc->i[2]=v; }
  if(dl_skip())return;
  if(g_cur&&k>=0&&n==0x2500)g_cur->texGenMode[k]=v; }
void WINAPI glTexGenf(DWORD coord,DWORD n,float v){ glTexGeni(coord,n,(int)v); }
void WINAPI glTexGeniv(DWORD coord,DWORD n,const int*v){
  float f[4]; int i; if(!v)return;
  for(i=0;i<4;i++)f[i]=(float)v[i]; glTexGenfv(coord,n,f); }
void WINAPI glTexGenfv(DWORD coord,DWORD n,const float*v){
  DCmd*dc=v?dl_rec(DL_TEXGENFV):NULL; int k=texgen_coord(coord); int i;
  if(dc){ dc->i[0]=(int)coord; dc->i[1]=(int)n;
    for(i=0;i<4;i++)dc->f[i]=v[i]; }
  if(dl_skip())return; if(!g_cur||!v||k<0)return;
  if(n==0x2500)g_cur->texGenMode[k]=(int)v[0];
  else if(n==0x2501)
    for(i=0;i<4;i++)g_cur->texGenPlane[k][i]=v[i];
  else if(n==0x2502){ float inv[16]; int j;
    if(mat_inv(g_cur->mv,inv))
      for(j=0;j<4;j++)g_cur->texGenEyePlane[k][j]=
        v[0]*inv[j*4+0]+v[1]*inv[j*4+1]+v[2]*inv[j*4+2]+v[3]*inv[j*4+3];
    else for(i=0;i<4;i++)g_cur->texGenEyePlane[k][i]=v[i]; } }
void WINAPI glTexGend(DWORD coord,DWORD n,double v){ glTexGeni(coord,n,(int)v); }
void WINAPI glTexGendv(DWORD coord,DWORD n,const double*v){
  float f[4]; int i; if(!v)return;
  for(i=0;i<4;i++)f[i]=(float)v[i]; glTexGenfv(coord,n,f); }
void WINAPI glGetLightfv(DWORD l,DWORD p,float*v){
  Light*L; int i; if(!g_cur||!v||l<0x4000||l>=0x4008)return;
  L=&g_cur->lights[l-0x4000];
  if(p==0x1200)for(i=0;i<4;i++)v[i]=L->amb[i];
  else if(p==0x1201)for(i=0;i<4;i++)v[i]=L->dif[i];
  else if(p==0x1202)for(i=0;i<4;i++)v[i]=L->spec[i];
  else if(p==0x1203)for(i=0;i<4;i++)v[i]=L->pos[i];
  else if(p==0x1204)for(i=0;i<3;i++)v[i]=L->spotDir[i];
  else if(p==0x1205)*v=L->spotExp;
  else if(p==0x1206)*v=L->spotCut;
  else if(p==0x1207)*v=L->attC;
  else if(p==0x1208)*v=L->attL;
  else if(p==0x1209)*v=L->attQ; }
void WINAPI glGetLightiv(DWORD l,DWORD p,int*v){
  float f[4]; int i,n=(p>=0x1205)?1:(p==0x1204?3:4);
  if(!v)return; glGetLightfv(l,p,f);
  for(i=0;i<n;i++)v[i]=(int)f[i]; }
void WINAPI glGetMaterialfv(DWORD face,DWORD p,float*v){
  int i; (void)face; if(!g_cur||!v)return;
  if(p==0x1200)for(i=0;i<4;i++)v[i]=g_cur->mAmb[i];
  else if(p==0x1201)for(i=0;i<4;i++)v[i]=g_cur->mDif[i];
  else if(p==0x1202)for(i=0;i<4;i++)v[i]=g_cur->mSpec[i];
  else if(p==0x1600)for(i=0;i<4;i++)v[i]=g_cur->mEmi[i];
  else if(p==0x1601)*v=g_cur->mShine; }
void WINAPI glGetMaterialiv(DWORD face,DWORD p,int*v){
  float f[4]; int i,n=(p==0x1601)?1:4;
  if(!v)return; glGetMaterialfv(face,p,f);
  for(i=0;i<n;i++)v[i]=(int)f[i]; }
void WINAPI glGetTexEnvfv(DWORD t,DWORD n,float*v){
  int i; (void)t; if(!g_cur||!v)return;
  if(n==0x2200)*v=(float)(g_cur->activeTex==0?g_cur->texEnvMode
    :g_cur->utexEnvMode[g_cur->activeTex-1]);
  else if(n==0x2201)for(i=0;i<4;i++)
    v[i]=(g_cur->activeTex==0?g_cur->texEnvColor
      :g_cur->utexEnvColor[g_cur->activeTex-1])[i];
  else { int u2=g_cur->activeTex;
    if(n==0x8571)*v=(float)g_cur->combRgb[u2];
    else if(n==0x8572)*v=(float)g_cur->combAlpha[u2];
    else if(n>=0x8580&&n<=0x8582)*v=(float)g_cur->combSrcRgb[u2][n-0x8580];
    else if(n>=0x8588&&n<=0x858A)*v=(float)g_cur->combSrcAlpha[u2][n-0x8588];
    else if(n>=0x8590&&n<=0x8592)*v=(float)g_cur->combOpRgb[u2][n-0x8590];
    else if(n>=0x8598&&n<=0x859A)*v=(float)g_cur->combOpAlpha[u2][n-0x8598];
    else if(n==0x8501)*v=g_cur->lodBias[u2];
    else if(n==0x8573)*v=g_cur->combRgbScale[u2];
    else if(n==0x0D1C)*v=g_cur->combAlphaScale[u2];
    else *v=0; } }
void WINAPI glGetTexEnviv(DWORD t,DWORD n,int*v){
  float f[4]; int i; if(!v)return; glGetTexEnvfv(t,n,f);
  if(n==0x2201)for(i=0;i<4;i++)v[i]=(int)f[i]; else *v=(int)f[0]; }
void WINAPI glGetTexParameterfv(DWORD t,DWORD n,float*v){
  Tex*tx; if(!g_cur||!v)return; tx=tex_bound_for(g_cur,t); if(!tx)return;
  if(n==0x2800)*v=(float)tx->magF;
  else if(n==0x2801)*v=(float)tx->minF;
  else if(n==0x2802)*v=(float)tx->wrapS;
  else if(n==0x2803)*v=(float)tx->wrapT;
  else if(n==0x8072)*v=(float)tx->wrapR;
  else if(n==0x884C)*v=(float)tx->cmpMode;
  else if(n==0x884D)*v=(float)(tx->cmpFunc?tx->cmpFunc:0x0203);
  else if(n==0x884E)*v=(float)(tx->depthMode?tx->depthMode:0x1909);
  else if(n==0x8191)*v=(float)tx->genMip;
  else if(n==0x813C)*v=(float)tx->baseLevel;
  else if(n==0x813D)*v=(float)tx->maxLevel;
  else if(n==0x813A)*v=tx->minLod;
  else if(n==0x813B)*v=tx->maxLod;
  else if(n==0x1004){ int i; for(i=0;i<4;i++)v[i]=tx->border[i]; } }
void WINAPI glGetTexParameteriv(DWORD t,DWORD n,int*v){
  float f=0; if(!v)return; glGetTexParameterfv(t,n,&f); *v=(int)f; }
void WINAPI glGetTexLevelParameterfv(DWORD t,int level,DWORD n,float*v){
  Tex*tx; if(!g_cur||!v)return; tx=tex_bound_for(g_cur,t); if(!tx)return;
  if(level<0||level>12){ *v=0; return; }
  if(level>0&&!tx->mip[level-1]){ *v=0; return; }
  if(n==0x1000)*v=(float)(level?tx->mipW[level-1]:tx->w);
  else if(n==0x1001)*v=(float)(level?tx->mipH[level-1]:tx->h);
  else if(n==0x8071)*v=(float)(tx->d>0?tx->d:1);
  else if(n==0x1003)*v=(float)(tx->compFmt?tx->compFmt
    :(tx->intFmt?tx->intFmt:0x1908));
  else if(n==0x884A)*v=depth_int_fmt(tx->intFmt)?8:0; /* DEPTH_SIZE: stored 8-bit */
  else if(n==0x86A1)*v=tx->compFmt?1:0; /* TEXTURE_COMPRESSED */
  else if(n==0x86A0)*v=(float)tx->compSize;
  else if(n==0x1004)*v=8;
  else if(n==0x1005)*v=8;
  else if(n==0x1006)*v=8;
  else if(n==0x1007)*v=8;
  else if(n==0x1008)*v=0;
  else if(n==0x1009)*v=0;
  else *v=0; }
void WINAPI glGetTexLevelParameteriv(DWORD t,int level,DWORD n,int*v){
  float f=0; if(!v)return; glGetTexLevelParameterfv(t,level,n,&f); *v=(int)f; }
void WINAPI glGetTexGenfv(DWORD coord,DWORD n,float*v){
  int k=texgen_coord(coord); int i; if(!g_cur||!v||k<0)return;
  if(n==0x2500)*v=(float)g_cur->texGenMode[k];
  else if(n==0x2501)
    for(i=0;i<4;i++)v[i]=g_cur->texGenPlane[k][i];
  else if(n==0x2502)
    for(i=0;i<4;i++)v[i]=g_cur->texGenEyePlane[k][i]; }
void WINAPI glGetTexGeniv(DWORD coord,DWORD n,int*v){
  float f[4]; int i; if(!v)return; glGetTexGenfv(coord,n,f);
  if(n==0x2500)*v=(int)f[0];
  else for(i=0;i<4;i++)v[i]=(int)f[i]; }
void WINAPI glGetTexGendv(DWORD coord,DWORD n,double*v){
  float f[4]; int i; if(!v)return; glGetTexGenfv(coord,n,f);
  if(n==0x2500)*v=f[0];
  else for(i=0;i<4;i++)v[i]=f[i]; }

/* ---- multitexture (GL 1.3 core, ex ARB): 4 units. ActiveTexture
   selects unit for texture state (enable/bind/env/texcoord);
   ClientActiveTexture selects texcoord array. MultiTexCoord sets a
   unit's current coords directly. COMBINE env, cube map and
   per-unit tex matrix/texgen are not yet modeled. ---- */
void WINAPI glActiveTexture(DWORD tex){
  DCmd*dc=dl_rec(DL_ACTIVETEX); if(dc)dc->i[0]=(int)tex;
  if(dl_skip())return;
  if(g_cur&&tex>=0x84C0&&tex<0x84C4)g_cur->activeTex=(int)(tex-0x84C0); }
void WINAPI glClientActiveTexture(DWORD tex){
  if(g_cur&&tex>=0x84C0&&tex<0x84C4)
    g_cur->clientActiveTex=(int)(tex-0x84C0); }
void WINAPI glMultiTexCoord3f(DWORD tex,float s,float t,float r){
  DCmd*dc=dl_rec(DL_MULTITEXCOORD);
  if(dc){ dc->i[0]=(int)tex; dc->f[0]=s; dc->f[1]=t; dc->f[2]=r; }
  if(dl_skip())return;
  if(g_cur&&tex>=0x84C0&&tex<0x84C4)
    set_texcoord(g_cur,(int)(tex-0x84C0),s,t,r); }
void WINAPI glMultiTexCoord1f(DWORD tex,float s){
  glMultiTexCoord3f(tex,s,0,0); }
void WINAPI glMultiTexCoord2f(DWORD tex,float s,float t){
  glMultiTexCoord3f(tex,s,t,0); }
void WINAPI glMultiTexCoord4f(DWORD tex,float s,float t,float r,float q){
  (void)q; glMultiTexCoord3f(tex,s,t,r); }
void WINAPI glMultiTexCoord1d(DWORD tex,double s){
  glMultiTexCoord3f(tex,(float)s,0,0); }
void WINAPI glMultiTexCoord2d(DWORD tex,double s,double t){
  glMultiTexCoord3f(tex,(float)s,(float)t,0); }
void WINAPI glMultiTexCoord3d(DWORD tex,double s,double t,double r){
  glMultiTexCoord3f(tex,(float)s,(float)t,(float)r); }
void WINAPI glMultiTexCoord4d(DWORD tex,double s,double t,double r,double q){
  (void)q; glMultiTexCoord3f(tex,(float)s,(float)t,(float)r); }
void WINAPI glMultiTexCoord1i(DWORD tex,int s){
  glMultiTexCoord3f(tex,(float)s,0,0); }
void WINAPI glMultiTexCoord2i(DWORD tex,int s,int t){
  glMultiTexCoord3f(tex,(float)s,(float)t,0); }
void WINAPI glMultiTexCoord3i(DWORD tex,int s,int t,int r){
  glMultiTexCoord3f(tex,(float)s,(float)t,(float)r); }
void WINAPI glMultiTexCoord4i(DWORD tex,int s,int t,int r,int q){
  (void)q; glMultiTexCoord3f(tex,(float)s,(float)t,(float)r); }
void WINAPI glMultiTexCoord1s(DWORD tex,short s){
  glMultiTexCoord3f(tex,s,0,0); }
void WINAPI glMultiTexCoord2s(DWORD tex,short s,short t){
  glMultiTexCoord3f(tex,s,t,0); }
void WINAPI glMultiTexCoord3s(DWORD tex,short s,short t,short r){
  glMultiTexCoord3f(tex,s,t,r); }
void WINAPI glMultiTexCoord4s(DWORD tex,short s,short t,short r,short q){
  (void)q; glMultiTexCoord3f(tex,s,t,r); }
void WINAPI glMultiTexCoord1fv(DWORD tex,const float*v){
  if(v)glMultiTexCoord3f(tex,v[0],0,0); }
void WINAPI glMultiTexCoord2fv(DWORD tex,const float*v){
  if(v)glMultiTexCoord3f(tex,v[0],v[1],0); }
void WINAPI glMultiTexCoord3fv(DWORD tex,const float*v){
  if(v)glMultiTexCoord3f(tex,v[0],v[1],v[2]); }
void WINAPI glMultiTexCoord4fv(DWORD tex,const float*v){
  if(v)glMultiTexCoord3f(tex,v[0],v[1],v[2]); }
void WINAPI glMultiTexCoord1dv(DWORD tex,const double*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],0,0); }
void WINAPI glMultiTexCoord2dv(DWORD tex,const double*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],(float)v[1],0); }
void WINAPI glMultiTexCoord3dv(DWORD tex,const double*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glMultiTexCoord4dv(DWORD tex,const double*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glMultiTexCoord1iv(DWORD tex,const int*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],0,0); }
void WINAPI glMultiTexCoord2iv(DWORD tex,const int*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],(float)v[1],0); }
void WINAPI glMultiTexCoord3iv(DWORD tex,const int*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glMultiTexCoord4iv(DWORD tex,const int*v){
  if(v)glMultiTexCoord3f(tex,(float)v[0],(float)v[1],(float)v[2]); }
void WINAPI glMultiTexCoord1sv(DWORD tex,const short*v){
  if(v)glMultiTexCoord3f(tex,v[0],0,0); }
void WINAPI glMultiTexCoord2sv(DWORD tex,const short*v){
  if(v)glMultiTexCoord3f(tex,v[0],v[1],0); }
void WINAPI glMultiTexCoord3sv(DWORD tex,const short*v){
  if(v)glMultiTexCoord3f(tex,v[0],v[1],v[2]); }
void WINAPI glMultiTexCoord4sv(DWORD tex,const short*v){
  if(v)glMultiTexCoord3f(tex,v[0],v[1],v[2]); }
