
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
typedef struct { float x,y,z,r,g,b,a,s,t,fog,cw; int edge; } Vert;
typedef struct { DWORD id; int w,h; BYTE* rgba; int wrapS,wrapT,minF,magF; } Tex;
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
  float cs,ct; int tex2d; Tex texs[16]; int boundTex;
  int blend, blendSrc, blendDst, alphaTest, alphaFunc; float alphaRef;
  BYTE* sb; int stencilTest, stencilFunc, stencilRef, clearStencil;
  DWORD stencilMask, stencilWriteMask; int stencilOpSFail, stencilOpDFail, stencilOpDPass;
  int scissorTest, scx, scy, scw, sch; int cmask[4];
  int fog, fogMode; float fogDensity, fogStart, fogEnd, fogColor[4];
  float nx,ny,nz; int lighting, normalizeN, colorMat, localViewer;
  Light lights[8]; float lmAmb[4];
  float mAmb[4],mDif[4],mSpec[4],mEmi[4],mShine;
  struct VArr_ { int on,size,type,stride; const void*ptr; } vaPos,vaCol,vaTex,vaNorm;
  struct VArr_ vaStack[4][4]; int vaTop;
  float rpX,rpY,rpZ,rpW; int rpValid; float rpR,rpG,rpB,rpA;
  float zoomX,zoomY;
  int unpackAlign,unpackRowLen,unpackSkipPix,unpackSkipRows,unpackLsb,unpackSwap;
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
  int texGenOn[4], texGenMode[4]; float texGenPlane[4][4];
  float texGenEyePlane[4][4];
} Ctx;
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
  DL_TEXENVFV,DL_TEXGENI,DL_TEXGENFV };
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
void WINAPI glTexCoord2f(float,float);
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
    case DL_TEXCOORD: glTexCoord2f(f[0],f[1]); break;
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
  c->zoomX=1;c->zoomY=1;c->unpackAlign=4;c->packAlign=4;
  c->renderMode=0x1C00; c->fbType=0x0600; c->grid1n=1;c->grid1u2=1;c->grid2nu=1;c->grid2nv=1;
  c->grid2u2=1;c->grid2v2=1;
  c->trScale[0]=c->trScale[1]=c->trScale[2]=c->trScale[3]=1;
  c->trDepthScale=1;c->rpR=c->rpG=c->rpB=c->rpA=1;
  { int i; for(i=0;i<6;i++)c->mapSize[i]=256;
    for(i=0;i<256;i++){ c->mapR[i]=c->mapG[i]=c->mapB[i]=c->mapA[i]=i/255.0f;
      c->mapS[i]=(DWORD)i; c->mapI[i]=(DWORD)i; } }
  c->fogMode=0x0800; c->fogDensity=1; c->fogStart=0; c->fogEnd=1;
  c->fogColor[0]=c->fogColor[1]=c->fogColor[2]=c->fogColor[3]=0;
  c->polyModeFront=c->polyModeBack=0x1B02; c->cullFaceMode=0x0405;
  c->frontFace=0x0901; c->lineWidth=1; c->pointSize=1;
  c->stippleFactor=1; c->stipplePattern=0xFFFF; c->logicOp=0x1503;
  c->shadeModel=0x1D01; c->edgeFlag=1; c->indexMask=0xFFFFFFFFu;
  c->texEnvMode=0x2100; c->texEnvColor[3]=1;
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
void WINAPI glClear(DWORD mask){
  Ctx*c=g_cur; int i,n; DWORD px; DCmd*dc=dl_rec(DL_CLEAR);
  if(dc)dc->i[0]=(int)mask; if(dl_skip())return;
  if(!c||c->renderMode!=0x1C00||!c->fb)return; ctx_size(c);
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
void WINAPI glBegin(DWORD mode){ if(g_cur&&g_cur->inEval){ g_cur->mode=(int)mode; g_cur->nv=0; return; } DCmd*dc=dl_rec(DL_BEGIN); if(dc)dc->i[0]=(int)mode; if(dl_skip())return; if(g_cur){g_cur->mode=(int)mode;g_cur->nv=0;g_cur->stipplePos=0;} }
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
  if(c->renderMode!=0x1C00)return;
  if(x<0||y<0||x>=c->w||y>=c->h)return;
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
      for(k=0;k<4;k++)
        o[k]=s[k]*blend_factor(c->blendSrc,k,r,g,b,a,dr,dg,db,da)
            +(k==0?dr:(k==1?dg:(k==2?db:da)))
             *blend_factor(c->blendDst,k,r,g,b,a,dr,dg,db,da);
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
static void line(Ctx*c,Vert*a,Vert*b);
static void point_stamp(Ctx*c,Vert*v){
  int cx=(int)(c->vx+(v->x+1)*0.5f*c->vw);
  int cy=(int)(c->h-(c->vy+(v->y+1)*0.5f*c->vh));
  int sz=(int)(c->pointSize+0.5f); int lo,hi,xx,yy;
  float zoff=c->polyOffPoint?c->polyZOff:0;
  if(sz<1)sz=1; if(sz>64)sz=64; lo=-(sz/2); hi=lo+sz-1;
  for(yy=lo;yy<=hi;yy++)for(xx=lo;xx<=hi;xx++)
    plot(c,cx+xx,cy+yy,v->r,v->g,v->b,v->a,v->z+zoff,v->fog);
}
static void tri(Ctx*c,Vert*a,Vert*b,Vert*d){
  float ax=c->vx+(a->x+1)*0.5f*c->vw, ay=c->h-(c->vy+(a->y+1)*0.5f*c->vh);
  float bx=c->vx+(b->x+1)*0.5f*c->vw, by=c->h-(c->vy+(b->y+1)*0.5f*c->vh);
  float dx=c->vx+(d->x+1)*0.5f*c->vw, dy=c->h-(c->vy+(d->y+1)*0.5f*c->vh);
  float area=edge(ax,ay,bx,by,dx,dy); float invArea; int x,y,x0,x1,y0,y1;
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
  x0=(int)mnx; x1=(int)mxx+1; y0=(int)mny; y1=(int)mxy+1;
  if(x0<0)x0=0; if(y0<0)y0=0; if(x1>c->w)x1=c->w; if(y1>c->h)y1=c->h;
  c->inPolyFill=1;
  for(y=y0;y<y1;y++)for(x=x0;x<x1;x++){
    float w0=edge(bx,by,dx,dy,x+0.5f,y+0.5f)*invArea;
    float w1=edge(dx,dy,ax,ay,x+0.5f,y+0.5f)*invArea;
    float w2=1-w0-w1;
    if(w0>=-0.001f&&w1>=-0.001f&&w2>=-0.001f)
      { float tc[4];
        float fr,fg,fb,fa;
        tex_sample(c,w0*a->s+w1*b->s+w2*d->s,w0*a->t+w1*b->t+w2*d->t,tc);
        if(c->shadeModel==0x1D00){ fr=c->flatOverride?c->flatR:d->r;
          fg=c->flatOverride?c->flatG:d->g; fb=c->flatOverride?c->flatB:d->b;
          fa=c->flatOverride?c->flatA:d->a; }
        else { fr=w0*a->r+w1*b->r+w2*d->r; fg=w0*a->g+w1*b->g+w2*d->g;
          fb=w0*a->b+w1*b->b+w2*d->b; fa=w0*a->a+w1*b->a+w2*d->a; }
        if(c->tex2d&&c->boundTex>=0){
          if(c->texEnvMode==0x1E01){ fr=tc[0];fg=tc[1];fb=tc[2];fa=tc[3]; }
          else if(c->texEnvMode==0x2101){ fr=fr*(1-tc[3])+tc[0]*tc[3];
            fg=fg*(1-tc[3])+tc[1]*tc[3]; fb=fb*(1-tc[3])+tc[2]*tc[3]; }
          else if(c->texEnvMode==0x0BE2){ fr=fr*(1-tc[0])+c->texEnvColor[0]*tc[0];
            fg=fg*(1-tc[1])+c->texEnvColor[1]*tc[1];
            fb=fb*(1-tc[2])+c->texEnvColor[2]*tc[2]; fa=fa*tc[3]; }
          else if(c->texEnvMode==0x0104){ fr+=tc[0];fg+=tc[1];fb+=tc[2];
            fa=fa*tc[3]; }
          else { fr*=tc[0];fg*=tc[1];fb*=tc[2];fa*=tc[3]; } }
        plot(c,x,y,fr,fg,fb,fa,w0*a->z+w1*b->z+w2*d->z+(c->polyOffFill?c->polyZOff:0),w0*a->fog+w1*b->fog+w2*d->fog); }
  }
  c->inPolyFill=0;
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
static void poly_prim(Ctx*c,Vert*v,int n){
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
  c->flatOverride=1; c->flatR=v[n-1].r; c->flatG=v[n-1].g;
  c->flatB=v[n-1].b; c->flatA=v[n-1].a;
  for(i=1;i+1<n;i++)tri(c,&v[0],&v[i],&v[i+1]);
  c->flatOverride=0;
}
void WINAPI glEnd(void){
  if(!(g_cur&&g_cur->inEval)){ DCmd*dc=dl_rec(DL_END); (void)dc; if(dl_skip())return; }
  Ctx*c=g_cur; int i; if(!c)return;
  if(c->renderMode!=0x1C00){ sel_fb_end(c); c->nv=0; return; }
  if(c->mode==4){ for(i=0;i+2<c->nv;i+=3)poly_prim(c,&c->verts[i],3); }
  else if(c->mode==7){ for(i=0;i+3<c->nv;i+=4)poly_prim(c,&c->verts[i],4); }
  else if(c->mode==5){ for(i=0;i+2<c->nv;i++)tri(c,&c->verts[i],&c->verts[i+1],&c->verts[i+2]); }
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
  int k; float sph[2]; int haveSph=0;
  for(k=0;k<2;k++){ float g; const float*p;
    if(!c->texGenOn[k])continue;
    if(c->texGenMode[k]==0x2402){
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
        mm=2*fsqrt_(f[0]*f[0]+f[1]*f[1]+(f[2]+1)*(f[2]+1));
        if(mm==0){ sph[0]=0.5f; sph[1]=0.5f; }
        else { sph[0]=f[0]/mm+0.5f; sph[1]=f[1]/mm+0.5f; }
        haveSph=1; }
      g=sph[k];
    } else if(c->texGenMode[k]==0x2401){ p=c->texGenPlane[k];
      g=p[0]*x+p[1]*y+p[2]*z+p[3]*w;
    } else { p=c->texGenEyePlane[k];
      g=p[0]*ex+p[1]*ey+p[2]*ez+p[3]*ew; }
    if(k==0)v->s=g; else v->t=g; }
}
static void vert_w(float x,float y,float z,float w){
  Ctx*c=g_cur; Vert*v; float ex,ey,ez,ew,cx,cy,cz,cw; const float*m;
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
  if(cw!=0){ cx/=cw; cy/=cw; cz/=cw; }
  v=&c->verts[c->nv++]; v->x=cx;v->y=cy;v->z=cz;v->s=c->cs;v->t=c->ct;v->cw=cw;v->edge=c->edgeFlag;v->fog=(ew!=0)?-(ez/ew):0;
  texgen_apply(c,v,x,y,z,w,ex,ey,ez,ew);
  if(c->lighting){ float lc[4]; float iw=(ew!=0)?1.0f/ew:1;
    light_vert(c,ex*iw,ey*iw,ez*iw,lc);
    v->r=lc[0];v->g=lc[1];v->b=lc[2];v->a=lc[3]; }
  else { v->r=c->vr;v->g=c->vg;v->b=c->vb;v->a=c->va; }
}
static void vert(float x,float y,float z){ vert_w(x,y,z,1); }
void WINAPI glVertex2d(double x,double y){ vert((float)x,(float)y,0); }
void WINAPI glVertex3d(double x,double y,double z){ vert((float)x,(float)y,(float)z); }
void WINAPI glVertex2f(float x,float y){ vert(x,y,0); }
void WINAPI glVertex3f(float x,float y,float z){ vert(x,y,z); }
void WINAPI glVertex2i(int x,int y){ vert((float)x,(float)y,0); }
void WINAPI glVertex3i(int x,int y,int z){ vert((float)x,(float)y,(float)z); }
void WINAPI glTexCoord2f(float s,float t){ DCmd*dc=dl_rec(DL_TEXCOORD); if(dc){dc->f[0]=s;dc->f[1]=t;} if(dl_skip())return; if(g_cur){g_cur->cs=s;g_cur->ct=t;} }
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
    case 0x1903: rgba[0]=v[0]; break;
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
void WINAPI glCopyPixels(int x,int y,int w,int h,DWORD type){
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
                         DWORD type,void*pixels){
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
const char* WINAPI glGetString(DWORD name){
  if(name==0x1F00)return "Muse";
  if(name==0x1F01)return "Wine-on-wasm software GL";
  if(name==0x1F02)return "1.1";
  if(name==0x1F03)return "";
  return "";
}
void WINAPI glEnable(DWORD c){ DCmd*dc=dl_rec(DL_ENABLE); if(dc)dc->i[0]=(int)c; if(dl_skip())return; if(!g_cur)return; if(c==0x0B71)g_cur->depthTest=1; else if(c==0x0DE1)g_cur->tex2d=1; else if(c==0x0BE2)g_cur->blend=1; else if(c==0x0BC0)g_cur->alphaTest=1; else if(c==0x0B90)g_cur->stencilTest=1; else if(c==0x0C11)g_cur->scissorTest=1; else if(c==0x0B60)g_cur->fog=1; else if(c==0x0B50)g_cur->lighting=1; else if(c==0x0BA1)g_cur->normalizeN=1; else if(c==0x0B57)g_cur->colorMat=1; else if(c==0x0B44)g_cur->cullTest=1; else if(c==0x0B24)g_cur->lineStippleOn=1;
else if(c==0x0B42)g_cur->polyStippleOn=1; else if(c==0x0BF2)g_cur->logicOpOn=1;
else if(c==0x8037)g_cur->polyOffFill=1; else if(c==0x2A02)g_cur->polyOffLine=1;
else if(c==0x2A01)g_cur->polyOffPoint=1; else if(c==0x0D10)g_cur->mapColor=1; else if(c==0x0D11)g_cur->mapStencil=1; else if(c>=0x0C60&&c<=0x0C63)g_cur->texGenOn[c-0x0C60]=1; else if(eval_set_cap(g_cur,c,1)){} else if(c>=0x4000&&c<0x4008)g_cur->lights[c-0x4000].on=1; }
void WINAPI glDisable(DWORD c){ DCmd*dc=dl_rec(DL_DISABLE); if(dc)dc->i[0]=(int)c; if(dl_skip())return; if(!g_cur)return; if(c==0x0B71)g_cur->depthTest=0; else if(c==0x0DE1)g_cur->tex2d=0; else if(c==0x0BE2)g_cur->blend=0; else if(c==0x0BC0)g_cur->alphaTest=0; else if(c==0x0B90)g_cur->stencilTest=0; else if(c==0x0C11)g_cur->scissorTest=0; else if(c==0x0B60)g_cur->fog=0; else if(c==0x0B50)g_cur->lighting=0; else if(c==0x0BA1)g_cur->normalizeN=0; else if(c==0x0B57)g_cur->colorMat=0; else if(c==0x0B44)g_cur->cullTest=0; else if(c==0x0B24)g_cur->lineStippleOn=0;
else if(c==0x0B42)g_cur->polyStippleOn=0; else if(c==0x0BF2)g_cur->logicOpOn=0;
else if(c==0x8037)g_cur->polyOffFill=0; else if(c==0x2A02)g_cur->polyOffLine=0;
else if(c==0x2A01)g_cur->polyOffPoint=0; else if(c==0x0D10)g_cur->mapColor=0; else if(c==0x0D11)g_cur->mapStencil=0; else if(c>=0x0C60&&c<=0x0C63)g_cur->texGenOn[c-0x0C60]=0; else if(eval_set_cap(g_cur,c,0)){} else if(c>=0x4000&&c<0x4008)g_cur->lights[c-0x4000].on=0; }
int WINAPI glIsEnabled(DWORD c){ if(!g_cur)return 0; if(c==0x0B71)return g_cur->depthTest; if(c==0x0DE1)return g_cur->tex2d; if(c==0x0BE2)return g_cur->blend; if(c==0x0BC0)return g_cur->alphaTest; if(c==0x0B90)return g_cur->stencilTest; if(c==0x0C11)return g_cur->scissorTest; if(c==0x0B60)return g_cur->fog; if(c==0x0B50)return g_cur->lighting; if(c==0x0BA1)return g_cur->normalizeN; if(c==0x0B57)return g_cur->colorMat; if(c==0x0B44)return g_cur->cullTest; if(c==0x0B24)return g_cur->lineStippleOn;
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
void WINAPI glBlendFunc(DWORD s,DWORD d){ DCmd*dc=dl_rec(DL_BLENDFUNC); if(dc){dc->i[0]=(int)s;dc->i[1]=(int)d;} if(dl_skip())return; if(g_cur){g_cur->blendSrc=(int)s;g_cur->blendDst=(int)d;} }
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
  if(p==0x0B65)g_cur->fogMode=(int)v; else if(p==0x0B62)g_cur->fogDensity=v;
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
  else if(g_cur&&n==0x0B21)*p=g_cur->lineWidth;
  else if(g_cur&&n==0x0B11)*p=g_cur->pointSize;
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
  Tex*tx; DCmd*dc=dl_rec(DL_TEXPARAMI);
  if(dc){dc->i[0]=(int)t;dc->i[1]=(int)n;dc->i[2]=v;}
  if(dl_skip())return;
  (void)t; tx=g_cur?tex_bound(g_cur):NULL; if(!tx)return;
  if(n==0x2802)tx->wrapS=v; else if(n==0x2803)tx->wrapT=v;
  else if(n==0x2801)tx->minF=v; else if(n==0x2800)tx->magF=v;
}
void WINAPI glTexParameterf(DWORD t,DWORD n,float v){ glTexParameteri(t,n,(int)v); }
void WINAPI glTexEnvi(DWORD t,DWORD n,int v){ DCmd*dc=dl_rec(DL_TEXENVI);
  if(dc){dc->i[0]=(int)t;dc->i[1]=(int)n;dc->i[2]=v;}
  if(dl_skip())return; (void)t;
  if(g_cur&&n==0x2200)g_cur->texEnvMode=v; }
void WINAPI glTexImage2D(DWORD t,int l,int f,int w,int h,int bd,DWORD fm,DWORD ty,const void* p){
  Tex*tx; const BYTE*src=(const BYTE*)p; int i,n,comp=0;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_TEXIMAGE);
    int cp=(fm==0x1908||fm==0x80E1)?4:(fm==0x1907||fm==0x80E0)?3:
           (fm==0x1909||fm==0x1906)?1:0;
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=(int)ty;
      dc->f[0]=(float)f; dc->f[1]=(float)w; dc->f[2]=(float)h;
      dc->f[3]=(float)bd;
      if(src&&cp&&ty==0x1401&&w>0&&h>0){ int nb=w*h*cp,j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)nb);
        if(dc->data)for(j=0;j<nb;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  (void)t;(void)f;(void)bd;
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
  Tex*tx; const BYTE*src=(const BYTE*)p; int x,y,comp=0;
  if(dl_recording(g_cur)){ DCmd*dc=dl_rec(DL_TEXSUBIMAGE);
    int cp=(fm==0x1908||fm==0x80E1)?4:(fm==0x1907||fm==0x80E0)?3:0;
    if(dc){ dc->i[0]=(int)t; dc->i[1]=l; dc->i[2]=(int)fm; dc->i[3]=(int)ty;
      dc->f[0]=(float)xo; dc->f[1]=(float)yo; dc->f[2]=(float)w;
      dc->f[3]=(float)h;
      if(src&&cp&&ty==0x1401&&w>0&&h>0){ int nb=w*h*cp,j;
        dc->data=HeapAlloc(GetProcessHeap(),8,(DWORD)nb);
        if(dc->data)for(j=0;j<nb;j++)((BYTE*)dc->data)[j]=src[j]; } }
    if(dl_skip())return; }
  (void)t;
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
  Tex*tx; DCmd*dc=dl_rec(DL_BINDTEX);
  if(dc){dc->i[0]=(int)t;dc->i[1]=(int)id;}
  if(dl_skip())return;
  (void)t; if(!g_cur)return;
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

/* ---- vertex arrays (GL 1.1 client state) ---- */
typedef struct { int on,size,type,stride; const void*ptr; } VArr;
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
static const BYTE* va_elem(VArr*a,int i){
  int st=a->stride?a->stride:a->size*va_tsize(a->type);
  return (const BYTE*)a->ptr+i*st;
}
static void array_elem(int i){
  Ctx*c=g_cur; float x=0,y=0,z=0,w=1; const BYTE*p; int k;
  float svr,svg,svb,sva,snx,sny,snz,scs,sct; int compile_only;
  if(!c)return;
  compile_only=dl_skip();
  svr=c->vr;svg=c->vg;svb=c->vb;sva=c->va;
  snx=c->nx;sny=c->ny;snz=c->nz;scs=c->cs;sct=c->ct;
  if(c->vaNorm.on&&c->vaNorm.ptr){ p=va_elem((VArr*)&c->vaNorm,i);
    c->nx=va_raw(p,c->vaNorm.type);
    c->ny=va_raw(p+va_tsize(c->vaNorm.type),c->vaNorm.type);
    c->nz=va_raw(p+2*va_tsize(c->vaNorm.type),c->vaNorm.type); }
  if(c->vaCol.on&&c->vaCol.ptr){ p=va_elem((VArr*)&c->vaCol,i);
    float col[4]={0,0,0,1};
    for(k=0;k<c->vaCol.size&&k<4;k++)
      col[k]=va_comp(p+k*va_tsize(c->vaCol.type),c->vaCol.type);
    c->vr=col[0];c->vg=col[1];c->vb=col[2];c->va=col[3]; }
  if(c->vaTex.on&&c->vaTex.ptr){ p=va_elem((VArr*)&c->vaTex,i);
    c->cs=va_raw(p,c->vaTex.type);
    c->ct=c->vaTex.size>1?va_raw(p+va_tsize(c->vaTex.type),c->vaTex.type):0; }
  if(dl_recording(c)){ DCmd*dc;
    if(c->vaNorm.on&&c->vaNorm.ptr){ dc=dl_rec(DL_NORMAL);
      if(dc){dc->f[0]=c->nx;dc->f[1]=c->ny;dc->f[2]=c->nz;} }
    if(c->vaCol.on&&c->vaCol.ptr){ dc=dl_rec(DL_COLOR);
      if(dc){dc->f[0]=c->vr;dc->f[1]=c->vg;dc->f[2]=c->vb;dc->f[3]=c->va;} }
    if(c->vaTex.on&&c->vaTex.ptr){ dc=dl_rec(DL_TEXCOORD);
      if(dc){dc->f[0]=c->cs;dc->f[1]=c->ct;} } }
  if(!c->vaPos.on||!c->vaPos.ptr){
    if(compile_only){ c->vr=svr;c->vg=svg;c->vb=svb;c->va=sva;
      c->nx=snx;c->ny=sny;c->nz=snz;c->cs=scs;c->ct=sct; }
    return; }
  p=va_elem((VArr*)&c->vaPos,i);
  x=va_raw(p,c->vaPos.type);
  if(c->vaPos.size>1)y=va_raw(p+va_tsize(c->vaPos.type),c->vaPos.type);
  if(c->vaPos.size>2)z=va_raw(p+2*va_tsize(c->vaPos.type),c->vaPos.type);
  if(c->vaPos.size>3){ w=va_raw(p+3*va_tsize(c->vaPos.type),c->vaPos.type);
    if(w!=0){ x/=w;y/=w;z/=w; } }
  vert(x,y,z);
  if(compile_only){ c->vr=svr;c->vg=svg;c->vb=svb;c->va=sva;
    c->nx=snx;c->ny=sny;c->nz=snz;c->cs=scs;c->ct=sct; }
}
void WINAPI glEnableClientState(DWORD cap){ if(!g_cur)return;
  if(cap==0x8074)g_cur->vaPos.on=1; else if(cap==0x8075)g_cur->vaNorm.on=1;
  else if(cap==0x8076)g_cur->vaCol.on=1; else if(cap==0x8078)g_cur->vaTex.on=1; }
void WINAPI glDisableClientState(DWORD cap){ if(!g_cur)return;
  if(cap==0x8074)g_cur->vaPos.on=0; else if(cap==0x8075)g_cur->vaNorm.on=0;
  else if(cap==0x8076)g_cur->vaCol.on=0; else if(cap==0x8078)g_cur->vaTex.on=0; }
void WINAPI glVertexPointer(int size,DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaPos.size=size;g_cur->vaPos.type=(int)type;
    g_cur->vaPos.stride=stride;g_cur->vaPos.ptr=ptr; } }
void WINAPI glColorPointer(int size,DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaCol.size=size;g_cur->vaCol.type=(int)type;
    g_cur->vaCol.stride=stride;g_cur->vaCol.ptr=ptr; } }
void WINAPI glTexCoordPointer(int size,DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaTex.size=size;g_cur->vaTex.type=(int)type;
    g_cur->vaTex.stride=stride;g_cur->vaTex.ptr=ptr; } }
void WINAPI glNormalPointer(DWORD type,int stride,const void*ptr){
  if(g_cur){ g_cur->vaNorm.size=3;g_cur->vaNorm.type=(int)type;
    g_cur->vaNorm.stride=stride;g_cur->vaNorm.ptr=ptr; } }
void WINAPI glArrayElement(int i){ array_elem(i); }
static int va_prim_step(DWORD mode){
  return mode==1?2:(mode==4?3:(mode==7?4:1));
}
void WINAPI glDrawArrays(DWORD mode,int first,int count){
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
void WINAPI glDrawElements(DWORD mode,int count,DWORD type,const void*idx){
  int i,step; if(!g_cur||count<=0||!idx)return; step=va_prim_step(mode);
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
  if(!c||!ptr)return;
  c->vaPos.on=c->vaCol.on=c->vaTex.on=c->vaNorm.on=0;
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
void WINAPI glVertex2fv(const float*v){ if(v)vert(v[0],v[1],0); }
void WINAPI glVertex3fv(const float*v){ if(v)vert(v[0],v[1],v[2]); }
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
void WINAPI glTexCoord3f(float s,float t,float r){ (void)r; glTexCoord2f(s,t); }
void WINAPI glTexCoord3d(double s,double t,double r){ (void)r; glTexCoord2f((float)s,(float)t); }
void WINAPI glTexCoord3i(int s,int t,int r){ (void)r; glTexCoord2f((float)s,(float)t); }
void WINAPI glTexCoord3s(short s,short t,short r){ (void)r; glTexCoord2f(s,t); }
void WINAPI glTexCoord4f(float s,float t,float r,float q){ (void)r;(void)q; glTexCoord2f(s,t); }
void WINAPI glTexCoord4d(double s,double t,double r,double q){ (void)r;(void)q; glTexCoord2f((float)s,(float)t); }
void WINAPI glTexCoord4i(int s,int t,int r,int q){ (void)r;(void)q; glTexCoord2f((float)s,(float)t); }
void WINAPI glTexCoord4s(short s,short t,short r,short q){ (void)r;(void)q; glTexCoord2f(s,t); }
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
void WINAPI glTexParameterfv(DWORD t,DWORD n,const float*v){ if(v)glTexParameterf(t,n,v[0]); }
void WINAPI glTexEnvf(DWORD t,DWORD n,float v){ glTexEnvi(t,n,(int)v); }
void WINAPI glTexEnviv(DWORD t,DWORD n,const int*v){ if(v)glTexEnvi(t,n,v[0]); }
void WINAPI glTexEnvfv(DWORD t,DWORD n,const float*v){
  DCmd*dc=v?dl_rec(DL_TEXENVFV):NULL; int i;
  if(dc){ dc->i[0]=(int)t; dc->i[1]=(int)n;
    for(i=0;i<4;i++)dc->f[i]=v[i]; }
  if(dl_skip())return; (void)t; if(!g_cur||!v)return;
  if(n==0x2200)g_cur->texEnvMode=(int)v[0];
  else if(n==0x2201)for(i=0;i<4;i++)g_cur->texEnvColor[i]=v[i]; }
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
  if(n==0x2200)*v=(float)g_cur->texEnvMode;
  else if(n==0x2201)for(i=0;i<4;i++)v[i]=g_cur->texEnvColor[i]; }
void WINAPI glGetTexEnviv(DWORD t,DWORD n,int*v){
  float f[4]; int i; if(!v)return; glGetTexEnvfv(t,n,f);
  if(n==0x2201)for(i=0;i<4;i++)v[i]=(int)f[i]; else *v=(int)f[0]; }
void WINAPI glGetTexParameterfv(DWORD t,DWORD n,float*v){
  Tex*tx; (void)t; if(!g_cur||!v)return; tx=tex_bound(g_cur); if(!tx)return;
  if(n==0x2800)*v=(float)tx->magF;
  else if(n==0x2801)*v=(float)tx->minF;
  else if(n==0x2802)*v=(float)tx->wrapS;
  else if(n==0x2803)*v=(float)tx->wrapT; }
void WINAPI glGetTexParameteriv(DWORD t,DWORD n,int*v){
  float f=0; if(!v)return; glGetTexParameterfv(t,n,&f); *v=(int)f; }
void WINAPI glGetTexLevelParameterfv(DWORD t,int level,DWORD n,float*v){
  Tex*tx; (void)t; if(!g_cur||!v)return; tx=tex_bound(g_cur); if(!tx)return;
  if(level!=0){ *v=0; return; }
  if(n==0x1000)*v=(float)tx->w;
  else if(n==0x1001)*v=(float)tx->h;
  else if(n==0x1003)*v=0x1908;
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
