/* ---- DirectX 6 立即模式（IDirect3D3 那一套，2026-12-23，魔法少年用） ----
 * 材質、光源、視埠、IDirect3DDevice3 介面、IDirect3DTexture2。
 * 繪圖核心沿用 Dev（與 IDirect3DDevice7 同一套軟體光柵），這裡只做介面轉換。
 * 由 ddraw_shim.c 引入。虛擬函式表順序照 d3d.h。 */

typedef struct Mat3 { void **vt; LONG ref; BYTE m[80]; } Mat3; /* D3DMATERIAL */
typedef struct Light3 { void **vt; LONG ref; DWORD l[19]; int idx; Dev *dev; } Light3;
typedef struct Vp3 { void **vt; LONG ref; DWORD v[11]; int v2; Dev *dev; Mat3 *bg;
  Light3 *lights[16]; void *bgdepth; } Vp3;

/* 共用的參考計數（物件開頭都是 vt, ref） */
typedef struct Obj { void **vt; LONG ref; } Obj;
static HRESULT WINAPI Obj_QI(void*self,const void*iid,void**out){
  (void)iid; if(!out)return DDERR_INVALIDPARAMS; ((Obj*)self)->ref++; *out=self; return DD_OK; }
static DWORD WINAPI Obj_AddRef(void*self){return ++((Obj*)self)->ref;}
static DWORD WINAPI Obj_Release(void*self){Obj*o=self;
  if(--o->ref<=0){free_(o);return 0;} return o->ref;}

/* ---- 材質 ---- */
static HRESULT WINAPI Mat3_Set(void*self,void*m){Mat3*o=self;
  if(m)memcpy_(o->m,m,80); return DD_OK;}
static HRESULT WINAPI Mat3_Get(void*self,void*m){Mat3*o=self;
  if(m)memcpy_(m,o->m,80); return DD_OK;}
static HRESULT WINAPI Mat3_GetHandle(void*self,void*dev,DWORD*h){(void)dev;
  if(h)*h=(DWORD)self; return DD_OK;}
static void *mat3_vt[]={(void*)Obj_QI,(void*)Obj_AddRef,(void*)Obj_Release,
  (void*)Mat3_Set,(void*)Mat3_Get,(void*)Mat3_GetHandle};
static HRESULT WINAPI D3D_CreateMaterial(void*self,void**out,void*unk){
  Mat3*o; (void)self;(void)unk; logmsg("D3D_CreateMaterial\n");
  if(!out)return DDERR_INVALIDPARAMS;
  o=alloc(sizeof(Mat3)); memset_(o,0,sizeof(Mat3)); o->vt=mat3_vt; o->ref=1;
  *out=o; return DD_OK; }

/* ---- 光源：D3DLIGHT／D3DLIGHT2 轉成裝置用的 D3DLIGHT7（104 位元組） ---- */
static void light3_apply(Light3*o){
  DWORD *d;
  if(!o->dev||o->idx<0)return;
  d=(DWORD*)o->dev->lights[o->idx];
  memset_(d,0,104);
  d[0]=o->l[1];                       /* 型別 */
  memcpy_(d+1,o->l+2,16);             /* 漫射 */
  memcpy_(d+5,o->l+2,16);             /* 反射高光 */
  memcpy_(d+13,o->l+6,52);            /* 位置、方向、範圍、衰減、角度 */
  o->dev->lightEnable[o->idx]=1; }
static HRESULT WINAPI Light3_Set(void*self,void*l){Light3*o=self; DWORD n;
  if(!l)return DDERR_INVALIDPARAMS;
  n=*(DWORD*)l; if(n>76)n=76; memcpy_(o->l,l,n); light3_apply(o); return DD_OK;}
static HRESULT WINAPI Light3_Get(void*self,void*l){Light3*o=self; DWORD n;
  if(!l)return DDERR_INVALIDPARAMS;
  n=*(DWORD*)l; if(n>76)n=76; memcpy_(l,o->l,n); return DD_OK;}
static HRESULT WINAPI Light3_Init(void*self,void*d3d){(void)self;(void)d3d;return DD_OK;}
static void *light3_vt[]={(void*)Obj_QI,(void*)Obj_AddRef,(void*)Obj_Release,
  (void*)Light3_Init,(void*)Light3_Set,(void*)Light3_Get};
static HRESULT WINAPI D3D_CreateLight(void*self,void**out,void*unk){
  Light3*o; (void)self;(void)unk; logmsg("D3D_CreateLight\n");
  if(!out)return DDERR_INVALIDPARAMS;
  o=alloc(sizeof(Light3)); memset_(o,0,sizeof(Light3)); o->vt=light3_vt; o->ref=1; o->idx=-1;
  *out=o; return DD_OK; }

/* ---- 視埠 ---- */
static void vp3_apply(Vp3*o){
  Dev*d=o->dev; DWORD*vp;
  if(!d||!o->v[3])return;
  vp=(DWORD*)d->viewport;
  vp[0]=o->v[1]; vp[1]=o->v[2]; vp[2]=o->v[3]; vp[3]=o->v[4];
  vp[4]=o->v[9]; vp[5]=o->v[10];     /* 最小／最大深度 */
  if(!o->v[10])((float*)vp)[5]=1.0f;
  { float*f=(float*)o->v; d->vclipOn=0;
    if(o->v2){ /* D3DVIEWPORT2：v[5..8]＝裁剪範圍 x、y（上緣）、寬、高 */
      if(f[7]>0&&f[8]>0){ d->vclip[0]=f[5]; d->vclip[1]=f[6]; d->vclip[2]=f[7]; d->vclip[3]=f[8]; d->vclipOn=1; } }
    else if(f[5]>0&&f[6]>0){ /* D3DVIEWPORT：v[5..6]＝每單位像素數 */
      float cw=(float)o->v[3]/f[5], ch=(float)o->v[4]/f[6];
      d->vclip[0]=-cw*0.5f; d->vclip[1]=ch*0.5f; d->vclip[2]=cw; d->vclip[3]=ch; d->vclipOn=1; } } }
static HRESULT WINAPI Vp3_Init(void*self,void*d3d){(void)self;(void)d3d;return DD_OK;}
static HRESULT WINAPI Vp3_Get(void*self,void*p){Vp3*o=self; DWORD n;
  if(!p)return DDERR_INVALIDPARAMS;
  n=*(DWORD*)p; if(n>44)n=44; memcpy_(p,o->v,n); return DD_OK;}
static HRESULT WINAPI Vp3_Set(void*self,void*p){Vp3*o=self; DWORD n;
  if(!p)return DDERR_INVALIDPARAMS;
  n=*(DWORD*)p; if(n>44)n=44; memcpy_(o->v,p,n); o->v2=0; vp3_apply(o); return DD_OK;}
static HRESULT WINAPI Vp3_Set2(void*self,void*p){Vp3*o=self; DWORD n;
  if(!p)return DDERR_INVALIDPARAMS;
  n=*(DWORD*)p; if(n>44)n=44; memcpy_(o->v,p,n); o->v2=1; vp3_apply(o); return DD_OK;}
/* TransformVertices：XYZ 經 world/view/proj 與視埠換成螢幕座標（遊戲用它算粒子等 2D 貼片的位置）。
 * D3DTRANSFORMDATA 的欄位：1=輸入、2=輸入跨距、3=輸出（sx sy sz rhw）、4=輸出跨距、5=齊次輸出（旗標 hx hy hz）、
 * 6=起始裁切旗標、7=交集、8=聯集、9..12=範圍矩形。旗標 1＝要算裁切。 */
static HRESULT WINAPI Vp3_Transform(void*self,DWORD n,void*data,DWORD flags,DWORD*off){
  Vp3*o=self; Dev*d=o->dev; DWORD*t=data,i,inter=0xFFFFFFFFu,uni=0,*vp; int clip=(flags&1)!=0;
  float vx,vy,vw,vh,minz,maxz; LONG x0=0x7FFFFFFF,y0=0x7FFFFFFF,x1=-0x7FFFFFFF,y1=-0x7FFFFFFF;
  if(!d||!t||!t[1]||!t[3])return DDERR_INVALIDPARAMS;
  vp=(DWORD*)d->viewport; vx=(float)vp[0]; vy=(float)vp[1]; vw=(float)vp[2]; vh=(float)vp[3];
  minz=((float*)vp)[4]; maxz=((float*)vp)[5];
  for(i=0;i<n;i++){
    float*in=(float*)((BYTE*)t[1]+i*t[2]),*out=(float*)((BYTE*)t[3]+i*t[4]),p[4],nx,ny,iw; DWORD c=0;
    p[0]=in[0]; p[1]=in[1]; p[2]=in[2]; p[3]=1.0f;
    mat_apply((float*)d->mats[4],p); mat_apply((float*)d->mats[2],p); mat_apply((float*)d->mats[3],p);
    if(clip){ float hw=p[3]; nx=p[0]; ny=p[1];
      if(d->vclipOn){ nx=(p[0]-(d->vclip[0]+d->vclip[2]*0.5f)*hw)*2.0f/d->vclip[2]; ny=(p[1]-(d->vclip[1]-d->vclip[3]*0.5f)*hw)*2.0f/d->vclip[3]; }
      if(nx<-hw)c|=1; if(nx>hw)c|=2; if(ny>hw)c|=4; if(ny<-hw)c|=8; if(p[2]<0)c|=0x10; if(p[2]>hw)c|=0x20;
      if(t[5]){ DWORD*h=(DWORD*)t[5]+i*4; h[0]=c; ((float*)h)[1]=p[0]; ((float*)h)[2]=p[1]; ((float*)h)[3]=p[2]; }
      inter&=c; uni|=c; }
    if(p[3]>0.000001f||p[3]<-0.000001f){ iw=1.0f/p[3]; }else iw=1.0f;
    nx=p[0]*iw; ny=p[1]*iw; vp_clip_ndc(d,&nx,&ny);
    /* 裁切到的頂點照寫輸出（遊戲拿它算 quad 角落，留舊值會讓影子之類的貼片歪掉）；範圍矩形只算未裁切的 */
    out[0]=vx+(nx+1.0f)*0.5f*vw; out[1]=vy+(1.0f-ny)*0.5f*vh; out[2]=minz+p[2]*iw*(maxz-minz); out[3]=iw;
    if(!c){ if((LONG)out[0]<x0)x0=(LONG)out[0]; if((LONG)out[0]>x1)x1=(LONG)out[0];
      if((LONG)out[1]<y0)y0=(LONG)out[1]; if((LONG)out[1]>y1)y1=(LONG)out[1]; } }
  if(!clip||!n)inter=0;
  t[7]=inter; t[8]=uni;
  if(x0<=x1){ t[9]=x0; t[10]=y0; t[11]=x1; t[12]=y1; }
  if(off)*off=inter;
  return DD_OK;}
static HRESULT WINAPI Vp3_LightElements(void*self,DWORD n,void*data){
  (void)self;(void)n;(void)data; return DD_OK;}
static HRESULT WINAPI Vp3_SetBackground(void*self,DWORD h){((Vp3*)self)->bg=(Mat3*)h; return DD_OK;}
static HRESULT WINAPI Vp3_GetBackground(void*self,DWORD*h,BOOL*valid){Vp3*o=self;
  if(h)*h=(DWORD)o->bg; if(valid)*valid=o->bg!=NULL; return DD_OK;}
static HRESULT WINAPI Vp3_SetBgDepth(void*self,void*s){((Vp3*)self)->bgdepth=s; return DD_OK;}
static HRESULT WINAPI Vp3_GetBgDepth(void*self,void**s,BOOL*valid){Vp3*o=self;
  if(s)*s=o->bgdepth; if(valid)*valid=o->bgdepth!=NULL; return DD_OK;}
static DWORD vp3_bgcolor(Vp3*o){
  float*c; DWORD out=0; int i; static const int sh[4]={16,8,0,24};
  if(!o->bg)return 0;
  c=(float*)(o->bg->m+4);
  for(i=0;i<4;i++){ float v=c[i]; if(v<0)v=0; if(v>1)v=1; out|=(DWORD)(v*255.0f+0.5f)<<sh[i]; }
  return out; }
static HRESULT WINAPI Vp3_Clear(void*self,DWORD n,void*rects,DWORD flags){Vp3*o=self;
  if(!o->dev)return DD_OK;
  return Dev_Clear(o->dev,n,rects,flags,vp3_bgcolor(o),1.0f,0); }
static HRESULT WINAPI Vp3_Clear2(void*self,DWORD n,void*rects,DWORD flags,
    DWORD color,float z,DWORD stencil){Vp3*o=self;
  if(!o->dev)return DD_OK;
  return Dev_Clear(o->dev,n,rects,flags,color,z,stencil); }
static HRESULT WINAPI Vp3_AddLight(void*self,void*light){Vp3*o=self; Light3*l=light; int i;
  if(!l)return DDERR_INVALIDPARAMS;
  for(i=0;i<16;i++)if(!o->lights[i]){ o->lights[i]=l; l->ref++; l->idx=i; l->dev=o->dev;
    light3_apply(l); return DD_OK; }
  return DDERR_INVALIDPARAMS; }
static HRESULT WINAPI Vp3_DeleteLight(void*self,void*light){Vp3*o=self; int i;
  for(i=0;i<16;i++)if(o->lights[i]&&(void*)o->lights[i]==light){
    if(o->dev)o->dev->lightEnable[i]=0;
    o->lights[i]->dev=NULL; o->lights[i]->idx=-1;
    Obj_Release(o->lights[i]); o->lights[i]=NULL; return DD_OK; }
  return DDERR_INVALIDPARAMS; }
static HRESULT WINAPI Vp3_NextLight(void*self,void*ref,void**out,DWORD flags){
  (void)self;(void)ref;(void)flags; if(out)*out=NULL; return DDERR_INVALIDPARAMS; }
static void *vp3_vt[]={(void*)Obj_QI,(void*)Obj_AddRef,(void*)Obj_Release,
  (void*)Vp3_Init,(void*)Vp3_Get,(void*)Vp3_Set,(void*)Vp3_Transform,
  (void*)Vp3_LightElements,(void*)Vp3_SetBackground,(void*)Vp3_GetBackground,
  (void*)Vp3_SetBgDepth,(void*)Vp3_GetBgDepth,(void*)Vp3_Clear,
  (void*)Vp3_AddLight,(void*)Vp3_DeleteLight,(void*)Vp3_NextLight,
  (void*)Vp3_Get,(void*)Vp3_Set2,(void*)Vp3_SetBgDepth,(void*)Vp3_GetBgDepth,
  (void*)Vp3_Clear2};
static HRESULT WINAPI D3D_CreateViewport(void*self,void**out,void*unk){
  Vp3*o; (void)self;(void)unk; logmsg("D3D_CreateViewport\n");
  if(!out)return DDERR_INVALIDPARAMS;
  o=alloc(sizeof(Vp3)); memset_(o,0,sizeof(Vp3)); o->vt=vp3_vt; o->ref=1;
  *out=o; return DD_OK; }

/* ---- IDirect3DTexture2：內嵌在表面裡 ---- */
#define TEX2S(p) ((Surface*)((BYTE*)(p)-__builtin_offsetof(Surface,tvt)))
static HRESULT WINAPI Tex2_QI(void*self,const void*iid,void**out){
  return Surf_QI(TEX2S(self),iid,out); }
static DWORD WINAPI Tex2_AddRef(void*self){return Surf_AddRef(TEX2S(self));}
static DWORD WINAPI Tex2_Release(void*self){return Surf_Release(TEX2S(self));}
static HRESULT WINAPI Tex2_GetHandle(void*self,void*dev,DWORD*h){(void)dev;
  if(h)*h=(DWORD)TEX2S(self); return DD_OK;}
static HRESULT WINAPI Tex2_PaletteChanged(void*self,DWORD start,DWORD count){
  (void)self;(void)start;(void)count; return DD_OK;}
static HRESULT WINAPI Tex2_Load(void*self,void*src){
  Surface*d=TEX2S(self),*s; DWORD y,n;
  if(!src)return DDERR_INVALIDPARAMS; s=TEX2S(src);
  n=s->pitch<d->pitch?s->pitch:d->pitch;
  gpu_sync(s); gpu_sync(d);
  for(y=0;y<s->h&&y<d->h;y++)memcpy_(d->pixels+y*d->pitch,s->pixels+y*s->pitch,n);
  if(s->pal)d->pal=s->pal;
  d->has_key_src=s->has_key_src; d->key_src=s->key_src;
  logmsg("Tex2_Load\n"); return DD_OK;}
static void *tex2_vt[]={(void*)Tex2_QI,(void*)Tex2_AddRef,(void*)Tex2_Release,
  (void*)Tex2_GetHandle,(void*)Tex2_PaletteChanged,(void*)Tex2_Load};

/* ---- IDirect3DDevice3 ---- */
static HRESULT WINAPI Dev3_QI(void*self,const void*iid,void**out){
  if(out&&iid0(iid)==0xB0AB3B60L){ ((Dev*)self)->ref++; *out=self; return DD_OK; }
  return Dev_QI(self,iid,out); }
static HRESULT WINAPI Dev3_GetCaps(void*self,void*hw,void*hel){(void)self;
  logmsg("Dev3_GetCaps\n");
  if(hw)dev3_fill((BYTE*)hw);
  if(hel){ memset_(hel,0,252); *(DWORD*)hel=252; }
  return DD_OK;}
static HRESULT WINAPI Dev3_GetStats(void*self,void*st){(void)self;(void)st;return DD_OK;}
static HRESULT WINAPI Dev3_AddViewport(void*self,void*vp){Vp3*o=vp;
  if(!o)return DDERR_INVALIDPARAMS; o->dev=self; o->ref++; vp3_apply(o); return DD_OK;}
static HRESULT WINAPI Dev3_DeleteViewport(void*self,void*vp){(void)self;
  if(!vp)return DDERR_INVALIDPARAMS; ((Vp3*)vp)->dev=NULL; Obj_Release(vp); return DD_OK;}
static HRESULT WINAPI Dev3_NextViewport(void*self,void*ref,void**out,DWORD f){
  (void)self;(void)ref;(void)f; if(out)*out=NULL; return DDERR_INVALIDPARAMS;}
/* 貼圖格式：照原版 ft.log 的需求（565／1555／4444／332／PAL8／L8／AL88） */
static HRESULT WINAPI Dev3_EnumTextureFormats(void*self,void*cb,void*ctx){
  static const DWORD tab[7][6]={ /* 旗標,位元數,R,G,B,A */
    {0x40,16,0xF800,0x07E0,0x001F,0},{0x41,16,0x7C00,0x03E0,0x001F,0x8000},
    {0x41,16,0x0F00,0x00F0,0x000F,0xF000},{0x40,8,0xE0,0x1C,0x03,0},
    {0x60,8,0,0,0,0},{0x20000,8,0xFF,0,0,0},{0x20001,16,0x00FF,0,0,0xFF00}};
  static DWORD f[8]; int k; (void)self;
  logmsg("Dev3_EnumTextureFormats\n"); if(!cb)return DDERR_INVALIDPARAMS;
  for(k=0;k<7;k++){ f[0]=32; f[1]=tab[k][0]; f[2]=0; f[3]=tab[k][1];
    f[4]=tab[k][2]; f[5]=tab[k][3]; f[6]=tab[k][4]; f[7]=tab[k][5];
    if(((PFN_TexFmtCb)cb)(f,ctx)==0/*D3DENUMRET_CANCEL*/)break; }
  return DD_OK;}
static HRESULT WINAPI Dev3_SetCurrentViewport(void*self,void*vp){Dev*d=self;
  if(!vp)return DDERR_INVALIDPARAMS; ((Vp3*)vp)->dev=d; d->vp3=vp; vp3_apply(vp); return DD_OK;}
static HRESULT WINAPI Dev3_GetCurrentViewport(void*self,void**out){Dev*d=self;
  if(!out)return DDERR_INVALIDPARAMS; *out=d->vp3; if(d->vp3)Obj_AddRef(d->vp3); return DD_OK;}
/* Begin／Vertex／Index／End 逐點輸入：收進緩衝，End 時一次繪出（只有一個裝置在用，用靜態狀態） */
static struct { DWORD type,fvf,stride,n,cap,ni,icap,nv; BYTE*v; WORD*idx; void*ext; int indexed; } g_bg;
static int bg_reserve(void**p,DWORD*cap,DWORD need,DWORD unit){
  if(need>*cap){ DWORD c=*cap?*cap*2:256; void*q; while(c<need)c*=2; q=alloc(c*unit); if(!q)return 0;
    if(*p){ memcpy_(q,*p,*cap*unit); free_(*p); } *p=q; *cap=c; } return 1; }
static int bg_start(DWORD type,DWORD fvf){
  int st,co,tl,to,so,no; if(!fvf_parse(fvf,&st,&co,&tl,&to,&so,&no))return 0;
  if(g_bg.v){ free_(g_bg.v); g_bg.v=NULL; } g_bg.cap=0; g_bg.n=0; g_bg.ni=0;
  g_bg.type=type; g_bg.fvf=fvf; g_bg.stride=st; return 1; }
static HRESULT WINAPI Dev3_Begin(void*self,DWORD type,DWORD fvf,DWORD flags){
  (void)self;(void)flags; if(!bg_start(type,fvf))return DDERR_INVALIDPARAMS; g_bg.indexed=0; return DD_OK;}
static HRESULT WINAPI Dev3_BeginIndexed(void*self,DWORD type,DWORD fvf,void*v,DWORD n,DWORD flags){
  (void)self;(void)flags; if(!v||!bg_start(type,fvf))return DDERR_INVALIDPARAMS;
  g_bg.indexed=1; g_bg.ext=v; g_bg.nv=n; return DD_OK;}
static HRESULT WINAPI Dev3_Vertex(void*self,void*v){ (void)self;
  if(!v||!g_bg.stride||g_bg.indexed)return DDERR_INVALIDPARAMS;
  if(!bg_reserve((void**)&g_bg.v,&g_bg.cap,g_bg.n+1,g_bg.stride))return DDERR_INVALIDPARAMS;
  memcpy_(g_bg.v+g_bg.n*g_bg.stride,v,g_bg.stride); g_bg.n++; return DD_OK;}
static HRESULT WINAPI Dev3_Index(void*self,DWORD i){ (void)self;
  if(!g_bg.indexed)return DDERR_INVALIDPARAMS;
  if(!bg_reserve((void**)&g_bg.idx,&g_bg.icap,g_bg.ni+1,2))return DDERR_INVALIDPARAMS;
  g_bg.idx[g_bg.ni++]=(WORD)i; return DD_OK;}
static HRESULT WINAPI Dev3_End(void*self,DWORD flags){ (void)flags;
  if(g_bg.stride){
    if(g_bg.indexed){ dev_raster((Dev*)self,g_bg.type,g_bg.fvf,(BYTE*)g_bg.ext,g_bg.nv,g_bg.idx,g_bg.ni); dev_draw((Dev*)self,g_bg.ni); }
    else if(g_bg.n){ dev_raster((Dev*)self,g_bg.type,g_bg.fvf,g_bg.v,g_bg.n,NULL,0); dev_draw((Dev*)self,g_bg.n); } }
  g_bg.stride=0; return DD_OK;}
static HRESULT WINAPI Dev3_SetRenderState(void*self,DWORD st,DWORD v){Dev*d=self;
  if(st==1){ d->tex[0]=(void*)v; legacy_tblend_alpha(d); return DD_OK; } /* TEXTUREHANDLE */
  if(st==21){ /* TEXTUREMAPBLEND：舊式混合模式換成階段設定 */
    d->tss[0][1]=(v==1||v==7)?2:4;  /* DECAL／COPY＝取貼圖，其餘相乘 */
    d->tss[0][2]=2; d->tss[0][3]=0;
    d->tss[0][4]=2; d->tss[0][5]=2;
    if(v==4)d->tss[0][4]=4,d->tss[0][5]=2,d->tss[0][6]=0;   /* MODULATEALPHA */
    d->tblend=v; legacy_tblend_alpha(d); }
  /* 舊式貼圖狀態映射到第 0 層，與 SetTextureStageState 後寫者贏（取樣只看 tss，
   * 先前 TEXTUREADDRESS 等被忽略，影子 quad 跨界被當 WRAP 裂成兩團）：
   * TEXTUREADDRESS(3)／ADDRESSU(44)／ADDRESSV(45) -> ADDRESS／U／V(12/13/14)、
   * BORDERCOLOR(43) -> 15、TEXTUREMAG(17)／TEXTUREMIN(18) -> MAG／MIN／MIP(16/17/18)。
   * TEXTUREPERSPECTIVE(4)、WRAPU(5)／WRAPV(6)、WRAP0..7(128..135) 由 Dev_SetRenderState 存入並同步。 */
  if(st==3){ d->tss[0][12]=d->tss[0][13]=d->tss[0][14]=v; d->rs[44]=d->rs[45]=v; }
  else if(st==44)d->tss[0][13]=v;
  else if(st==45)d->tss[0][14]=v;
  else if(st==43)d->tss[0][15]=v;
  else if(st==17)d->tss[0][16]=(v==2||v==4||v==5||v==6)?2:1; /* D3DFILTER_* 的 LINEAR 系 -> LINEAR，其餘 POINT */
  else if(st==18){ d->tss[0][17]=(v==2||v==5||v==6)?2:1;
    d->tss[0][18]=(v==4||v==6)?2:(v==3||v==5)?1:0; } /* MIPLINEAR／MIPNEAREST 拆到 MIPFILTER */
  return Dev_SetRenderState(self,st,v); }
static HRESULT WINAPI Dev3_GetLightState(void*self,DWORD st,DWORD*v){Dev*d=self;
  if(v)*v=(st<16)?d->ls[st]:0; return DD_OK;}
static HRESULT WINAPI Dev3_SetLightState(void*self,DWORD st,DWORD v){Dev*d=self;
  if(st<16)d->ls[st]=v;
  if(st==1&&v)memcpy_(d->material,((Mat3*)v)->m+4,68);  /* MATERIAL */
  if(st==2)d->rs[139]=v;                                 /* AMBIENT */
  return DD_OK;}
static HRESULT WINAPI Dev3_SetClipStatus(void*self,void*cs){(void)self;(void)cs; return DD_OK;} /* 只是應用程式給的提示值 */
static HRESULT WINAPI Dev3_DrawPrimitiveVB(void*self,DWORD t,void*vb,DWORD start,
    DWORD count,DWORD flags){ return Dev_DrawPrimitiveVB(self,t,vb,start,count,flags); }
static HRESULT WINAPI Dev3_DrawIndexedPrimitiveVB(void*self,DWORD t,void*vb,
    void*idx,DWORD ic,DWORD flags){ VBuf*b=vb;
  return Dev_DrawIndexedPrimitiveVB(self,t,vb,0,b?b->num:0,idx,ic,flags); }
static HRESULT WINAPI Dev3_GetTexture(void*self,DWORD stage,void**out){Dev*d=self;
  Surface*t;
  if(!out)return DDERR_INVALIDPARAMS;
  t=(stage<8)?(Surface*)d->tex[stage]:NULL;
  if(!t){ *out=NULL; return DD_OK; }
  t->ref++; *out=&t->tvt; return DD_OK;}
static HRESULT WINAPI Dev3_SetTexture(void*self,DWORD stage,void*tex){Dev*d=self;
  if(stage<8)d->tex[stage]=tex?(void*)TEX2S(tex):NULL;
  if(!stage)legacy_tblend_alpha(d);
  return DD_OK;}
static void *dev3_vt[]={
  (void*)Dev3_QI,(void*)Dev_AddRef,(void*)Dev_Release,(void*)Dev3_GetCaps,
  (void*)Dev3_GetStats,(void*)Dev3_AddViewport,(void*)Dev3_DeleteViewport,
  (void*)Dev3_NextViewport,(void*)Dev3_EnumTextureFormats,(void*)Dev_BeginScene,
  (void*)Dev_EndScene,(void*)Dev_GetDirect3D,(void*)Dev3_SetCurrentViewport,
  (void*)Dev3_GetCurrentViewport,(void*)Dev_SetRenderTarget,(void*)Dev_GetRenderTarget,
  (void*)Dev3_Begin,(void*)Dev3_BeginIndexed,(void*)Dev3_Vertex,
  (void*)Dev3_Index,(void*)Dev3_End,
  (void*)Dev_GetRenderState,(void*)Dev3_SetRenderState,
  (void*)Dev3_GetLightState,(void*)Dev3_SetLightState,
  (void*)Dev_SetTransform,(void*)Dev_GetTransform,(void*)Dev_MultiplyTransform,
  (void*)Dev_DrawPrimitive,(void*)Dev_DrawIndexedPrimitive,
  (void*)Dev3_SetClipStatus,(void*)Dev_GetClipStatus,
  (void*)Dev_DrawPrimitiveStrided,(void*)Dev_DrawIndexedPrimitiveStrided,
  (void*)Dev3_DrawPrimitiveVB,(void*)Dev3_DrawIndexedPrimitiveVB,
  (void*)Dev_ComputeSphereVisibility,(void*)Dev3_GetTexture,(void*)Dev3_SetTexture,
  (void*)Dev_GetTextureStageState,(void*)Dev_SetTextureStageState,
  (void*)Dev_ValidateDevice};
