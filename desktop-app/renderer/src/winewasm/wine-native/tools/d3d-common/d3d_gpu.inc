/* Direct3D 8／9 轉接層的顯示卡轉送（兩個 DLL 共用）。宿主端：gfx-idiom/gl_forward.js（畫面緩衝、直接顯示、讀回）＋ d3d_forward.js（狀態與著色器）。
 * 作法：狀態（繪圖狀態、貼圖階段、矩陣、燈光…）只送變過的字組；頂點、索引、貼圖只送位址，每次繪圖敲門一次，宿主當場讀走。
 * 開關：宿主在 0x00f011b8 寫魔數才開；任何一次失敗就永久改回軟體畫法。
 * 畫面平時留在顯示卡：客體要讀寫像素之前先 gpu_rd（讀回），寫過之後 gpu_wr（下次繪圖前整張送上去）。 */
#ifdef D3DG_TYPES
#undef D3DG_TYPES
#define NXF 14   /* 0 視角 1 投影 2..5 世界 6..13 貼圖 */
typedef struct { DWORD rsd[8],tssd[8]; DWORD xfd,lightd,vpd,matd,lond,clipd,scd,cullOnly; DWORD id; } GDev;
#else
#define D3DG_MAGIC 0x31443344u /* 'D3D1' */
#define FWD_MAGIC 0x46414734u
#define FWD_KEPT 0x200
#define D3DG_CAP 8192
/* 狀態字組的位置，與 d3d_forward.js 一致 */
#define GS_RS 0
#define GS_TSS 256
#define GS_XF 512
#define GS_VP 736
#define GS_MAT 742
#define GS_LIGHT 760
#define GS_LON 968
#define GS_CLIP 969
#define GS_SC 993
#define GS_TEX 1000
#define GS_END 1008
typedef struct { DWORD*bits; DWORD w,h; DWORD ver; BYTE gpuNew,cpuNew,opaque; } GTgt;
static GTgt g_gt[64];
static DWORD*g_cb; static DWORD g_cn; static int g_gst; static DWORD g_uid; static GTgt*g_ct; static DWORD g_texs[8]; static DWORD g_texdev;
static DWORD gpu_newid(void){ return ++g_uid; }
static int gpu_on(void){
  if(!g_gst){ g_gst=-1;
    if(*(volatile DWORD*)0x00f011b8==D3DG_MAGIC){ g_cb=HeapAlloc(GetProcessHeap(),0,D3DG_CAP*4); if(g_cb)g_gst=1; } }
  return g_gst>0; }
static GTgt* gt_find(const void*bits){ int i; if(bits)for(i=0;i<64;i++)if(g_gt[i].bits==bits)return &g_gt[i]; return NULL; }
/* 交出目前累積的清單。回傳 0＝已讀回、FWD_KEPT＝畫好沒讀回、其他＝失敗（之後都走軟體） */
static DWORD gpu_bell(void){ DWORD r,n=g_cn; GTgt*t=g_ct;
  if(!n||!t)return FWD_KEPT;
  g_cn=0; g_ct=NULL;
  __asm__ volatile("int $0xfa":"=a"(r):"a"(FWD_MAGIC),"b"(g_cb),"c"(n*4),"d"(t->bits):"memory","cc");
  if(r==0)t->gpuNew=0;
  else if(r!=FWD_KEPT)g_gst=-1;
  return r; }
/* 開始排指令到畫面 t；清單已滿或換畫面時先交出去 */
static DWORD* gpu_room(GTgt*t,DWORD words){ DWORD*p;
  if(g_cn&&(g_ct!=t||g_cn+words>D3DG_CAP))gpu_bell();
  if(g_gst<0)return NULL;
  if(!g_cn){ g_ct=t; g_cb[0]=0; g_cb[1]=t->w; g_cb[2]=t->h; g_cb[3]=19; g_cb[4]=t->opaque; g_cn=5;
    if(t->cpuNew){ g_cb[g_cn++]=16; t->cpuNew=0; } }
  p=g_cb+g_cn; g_cn+=words; return p; }
/* 客體要讀這段像素：顯示卡那份比較新就讀回 */
static void gpu_rd(const void*bits){ GTgt*t; DWORD*p;
  if(g_gst<=0)return;
  if(g_cn)gpu_bell();
  t=gt_find(bits); if(!t||!t->gpuNew||g_gst<0)return;
  p=gpu_room(t,1); if(!p)return; p[0]=9; gpu_bell(); t->ver++; }
/* 客體寫過這段像素（呼叫前要已經 gpu_rd 過，除非整張重寫） */
static void gpu_wr(const void*bits){ GTgt*t; if(g_gst<=0)return; t=gt_find(bits); if(t){ t->cpuNew=1; t->gpuNew=0; t->ver++; } }
/* 記憶體要釋放了 */
static void gpu_drop(const void*bits){ GTgt*t; DWORD*p;
  if(g_gst<=0)return;
  if(g_cn)gpu_bell();
  t=gt_find(bits); if(!t)return;
  t->cpuNew=0; p=gpu_room(t,1); if(p){ p[0]=20; gpu_bell(); }
  t->bits=NULL; t->gpuNew=0; }
static int fmt_opaque(DWORD f){ return !(f==21||f==25||f==26||f==32||f==31||f==0); }
static GTgt* gt_cur(Dev*d){ GTgt*t; int i;
  if(!gpu_on()||!d->fb||!d->w||!d->h||d->w>8192||d->h>8192)return NULL;
  t=gt_find(d->fb); if(t&&t->w==d->w&&t->h==d->h)return t;
  if(t)gpu_drop(d->fb);
  for(i=0;i<64;i++)if(!g_gt[i].bits)break;
  if(i==64)return NULL;
  t=&g_gt[i]; t->bits=d->fb; t->w=d->w; t->h=d->h; t->gpuNew=0; t->cpuNew=1; t->ver++; t->opaque=(BYTE)fmt_opaque(d->rtfmt); return t; }
static void gpu_all_dirty(Dev*d){ int i; for(i=0;i<8;i++){ d->g.rsd[i]=~0u; d->g.tssd[i]=~0u; }
  d->g.xfd=~0u; d->g.lightd=~0u; d->g.vpd=d->g.matd=d->g.lond=d->g.clipd=d->g.scd=1; g_texdev=0; }
static int gpu_state(GTgt*t,DWORD off,const void*src,DWORD n){ DWORD i; const DWORD*s=src; DWORD*p=gpu_room(t,3+n);
  if(!p)return 0; p[0]=10; p[1]=off; p[2]=n; for(i=0;i<n;i++)p[3+i]=s[i]; return 1; }
/* 32 個字組裡變過的：把相近的併成一段送 */
static int gpu_bits(GTgt*t,DWORD off,const DWORD*src,DWORD m){ int i=0,j,k;
  while(m){ while(!(m&(1u<<i)))i++; for(j=k=i;j<32&&j-k<4;j++)if(m&(1u<<j))k=j;
    if(!gpu_state(t,off+i,src+i,(DWORD)(k-i+1)))return 0;
    for(;i<=k;i++)m&=~(1u<<i); if(i>=32)break; }
  return 1; }
static int gpu_tex(GTgt*t,Tex*x){ GTgt*s=gt_find(x->lv[0]); DWORD a=x->ver,b=s?s->ver:0,l; DWORD*p;
  if(x->sfmt==40||x->sfmt==41)a+=x->dev->palVer<<12;
  if(s&&s->gpuNew){ if(s==t)return 1; if(x->sentA==~a&&x->sentB==b)return 1;
    p=gpu_room(t,5); if(!p)return 0; p[0]=15; p[1]=x->id; p[2]=(DWORD)s->bits; p[3]=s->w; p[4]=s->h; x->sentA=~a; x->sentB=b; return 1; }
  if(x->sentA==a&&x->sentB==b)return 1;
  for(l=0;l<x->levels;l++){ if(!x->lv[l])break;
    p=gpu_room(t,11); if(!p)return 0;
    p[0]=13; p[1]=x->id; p[2]=l; p[3]=x->sfmt; p[4]=tex_lw(x,l); p[5]=tex_lh(x,l); p[6]=x->levels; p[7]=(DWORD)x->lv[l];
    p[8]=fmt_pitch(x->sfmt,tex_lw(x,l)); p[9]=fmt_rows(x->sfmt,tex_lh(x,l)); p[10]=(DWORD)x->dev->pal[x->dev->curPal&15]; }
  x->sentA=a; x->sentB=b; return 1; }
static int gpu_sync_state(Dev*d,GTgt*t){ int i; GDev*g=&d->g; DWORD m;
  if(g_texdev!=g->id){ if(g_texdev){ DWORD k=g->id; gpu_all_dirty(d); g->id=k; } for(i=0;i<8;i++)g_texs[i]=~0u; g_texdev=g->id; }
  for(i=0;i<8;i++){
    if((m=g->rsd[i])){ if(!gpu_bits(t,GS_RS+i*32,d->rs+i*32,m))return 0; g->rsd[i]=0; }
    if((m=g->tssd[i])){ if(!gpu_bits(t,GS_TSS+i*32,d->tss[i],m))return 0; g->tssd[i]=0; } }
  if(g->xfd){ for(i=0;i<NXF;i++)if(g->xfd&(1u<<i)&&!gpu_state(t,GS_XF+i*16,d->xf[i],16))return 0; g->xfd=0; }
  if(g->vpd){ if(!gpu_state(t,GS_VP,d->vp,6))return 0; g->vpd=0; }
  if(g->matd){ if(!gpu_state(t,GS_MAT,d->mat,17))return 0; g->matd=0; }
  if(g->lightd){ for(i=0;i<8;i++)if(g->lightd&(1u<<i)&&!gpu_state(t,GS_LIGHT+i*26,d->lights[i],26))return 0; g->lightd=0; }
  if(g->lond){ m=0; for(i=0;i<8;i++)if(d->lightOn[i])m|=1u<<i; if(!gpu_state(t,GS_LON,&m,1))return 0; g->lond=0; }
  if(g->clipd){ if(!gpu_state(t,GS_CLIP,d->clip,24))return 0; g->clipd=0; }
  if(g->scd){ LONG*s=d->scissor; if(!gpu_state(t,GS_SC,s,4))return 0; g->scd=0; }
  for(i=0;i<8;i++){ Tex*x=(Tex*)d->tex[i]; DWORD id=0;
    if(x&&x->lv[0]&&d->tss[i][1]!=1){ if(!gpu_tex(t,x))return 0; id=x->id; }
    if(id!=g_texs[i]){ if(!gpu_state(t,GS_TEX+i,&id,1))return 0; g_texs[i]=id; } }
  return 1; }
/* 回 1＝宿主畫好了；0＝呼叫端走軟體。verts＝索引 0 的頂點；avail＝從 verts 起可讀的位元組（0＝不知道） */
static int gpu_draw(Dev*d,DWORD type,UINT count,const BYTE*verts,UINT stride,const void*idx,DWORD isz,Buf*vb){
  GTgt*t; DWORD*p; DWORD r;
  if(g_gst<0)return 0;
  if(!count||!verts||!stride)return 1;
  t=gt_cur(d); if(!t)return 0;
  if(!gpu_sync_state(d,t))return 0;
  p=gpu_room(t,12); if(!p)return 0;
  p[0]=11; p[1]=type; p[2]=count; p[3]=(DWORD)verts; p[4]=stride; p[5]=(DWORD)idx; p[6]=isz; p[7]=d->fvf;
  p[8]=vb?vb->id:0; p[9]=vb?vb->ver:0; p[10]=vb?(DWORD)vb->bits:0; p[11]=vb?vb->len:0;
  t->gpuNew=1; t->ver++;
  r=gpu_bell(); return r==0||r==FWD_KEPT; }
static int gpu_clear(Dev*d,DWORD n,const LONG*rects,DWORD flags,DWORD color,float zv,DWORD stencil){
  GTgt*t; DWORD*p; DWORD i; union{float f;DWORD u;}x; x.f=zv;
  if(g_gst<0)return 0;
  t=gt_cur(d); if(!t)return 0;
  if(!rects)n=0; if(n>256)n=256;
  if(d->g.vpd){ if(!gpu_state(t,GS_VP,d->vp,6))return 0; d->g.vpd=0; }
  p=gpu_room(t,6+n*4); if(!p)return 0;
  p[0]=12; p[1]=flags; p[2]=color; p[3]=x.u; p[4]=stencil; p[5]=n; for(i=0;i<n*4;i++)p[6+i]=(DWORD)rects[i];
  t->gpuNew=1; t->ver++; return 1; }
/* 直接顯示：最上層、沒有子視窗、看得見才行；大小不同由宿主縮放。回 1＝已經在畫面上 */
static int gpu_present(DWORD*bits,HWND w){
  static int looked; static HWND (WINAPI*pAnc)(HWND,DWORD); static HWND (WINAPI*pWin)(HWND,DWORD); static BOOL (WINAPI*pC2S)(HWND,LONG*); static BOOL (WINAPI*pVis)(HWND);
  LONG rc[4],pt[2]={0,0}; GTgt*t; DWORD*p;
  if(g_gst<=0)return 0;
  t=gt_find(bits); if(!t)return 0;
  if(!looked){ HANDLE u=GetModuleHandleA("user32.dll"); looked=1;
    if(u){ pAnc=(void*)GetProcAddress(u,"GetAncestor"); pWin=(void*)GetProcAddress(u,"GetWindow"); pC2S=(void*)GetProcAddress(u,"ClientToScreen"); pVis=(void*)GetProcAddress(u,"IsWindowVisible"); } }
  if(!pAnc||!pWin||!pC2S||!pVis)return 0;
  if(!GetClientRect(w,rc)||rc[2]<=0||rc[3]<=0||!pVis(w)||pAnc(w,2)!=w||pWin(w,5)||!pC2S(w,pt))return 0;
  p=gpu_room(t,6); if(!p)return 0;
  p[0]=18; p[1]=(DWORD)w; p[2]=(DWORD)pt[0]; p[3]=(DWORD)pt[1]; p[4]=(DWORD)rc[2]; p[5]=(DWORD)rc[3];
  return gpu_bell()==FWD_KEPT; }
static void gpu_del(DWORD op,DWORD id){ DWORD*p; GTgt*t=g_ct; int i;   /* 14 貼圖、17 頂點緩衝 */
  if(g_gst<=0||!id)return;
  if(!t)for(i=0;i<64;i++)if(g_gt[i].bits){ t=&g_gt[i]; break; }
  if(!t)return;
  p=gpu_room(t,2); if(p){ p[0]=op; p[1]=id; } }
#endif
