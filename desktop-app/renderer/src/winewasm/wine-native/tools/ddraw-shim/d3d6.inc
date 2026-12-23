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
static HRESULT WINAPI Vp3_Transform(void*self,DWORD n,void*data,DWORD flags,DWORD*off){
  (void)self;(void)n;(void)data;(void)flags; logmsg("Vp3_TransformVertices stub\n");
  if(off)*off=0; return DD_OK;}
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
/* Begin／Vertex／Index 逐點輸入：魔法少年未用到，有呼叫就留記錄 */
static HRESULT WINAPI Dev3_Begin(void*self,DWORD a,DWORD b,DWORD c){
  (void)self;(void)a;(void)b;(void)c; logmsg("Dev3_Begin stub\n"); return DD_OK;}
static HRESULT WINAPI Dev3_BeginIndexed(void*self,DWORD a,DWORD b,void*v,DWORD n,DWORD f){
  (void)self;(void)a;(void)b;(void)v;(void)n;(void)f; logmsg("Dev3_BeginIndexed stub\n"); return DD_OK;}
static HRESULT WINAPI Dev3_Stub1(void*self,DWORD a){(void)self;(void)a;
  logmsg("Dev3 stub1\n"); return DD_OK;}
static HRESULT WINAPI Dev3_SetRenderState(void*self,DWORD st,DWORD v){Dev*d=self;
  if(st==1){ d->tex[0]=(void*)v; return DD_OK; } /* TEXTUREHANDLE */
  if(st==21){ /* TEXTUREMAPBLEND：舊式混合模式換成階段設定 */
    d->tss[0][1]=(v==1||v==7)?2:4;  /* DECAL／COPY＝取貼圖，其餘相乘 */
    d->tss[0][2]=2; d->tss[0][3]=0;
    d->tss[0][4]=2; d->tss[0][5]=2; }
  return Dev_SetRenderState(self,st,v); }
static HRESULT WINAPI Dev3_GetLightState(void*self,DWORD st,DWORD*v){Dev*d=self;
  if(v)*v=(st<16)?d->ls[st]:0; return DD_OK;}
static HRESULT WINAPI Dev3_SetLightState(void*self,DWORD st,DWORD v){Dev*d=self;
  if(st<16)d->ls[st]=v;
  if(st==1&&v)memcpy_(d->material,((Mat3*)v)->m+4,68);  /* MATERIAL */
  if(st==2)d->rs[139]=v;                                 /* AMBIENT */
  return DD_OK;}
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
  return DD_OK;}
static void *dev3_vt[]={
  (void*)Dev3_QI,(void*)Dev_AddRef,(void*)Dev_Release,(void*)Dev3_GetCaps,
  (void*)Dev3_GetStats,(void*)Dev3_AddViewport,(void*)Dev3_DeleteViewport,
  (void*)Dev3_NextViewport,(void*)Dev3_EnumTextureFormats,(void*)Dev_BeginScene,
  (void*)Dev_EndScene,(void*)Dev_GetDirect3D,(void*)Dev3_SetCurrentViewport,
  (void*)Dev3_GetCurrentViewport,(void*)Dev_SetRenderTarget,(void*)Dev_GetRenderTarget,
  (void*)Dev3_Begin,(void*)Dev3_BeginIndexed,(void*)Dev3_Stub1/*Vertex*/,
  (void*)Dev3_Stub1/*Index*/,(void*)Dev3_Stub1/*End*/,
  (void*)Dev_GetRenderState,(void*)Dev3_SetRenderState,
  (void*)Dev3_GetLightState,(void*)Dev3_SetLightState,
  (void*)Dev_SetTransform,(void*)Dev_GetTransform,(void*)Dev_MultiplyTransform,
  (void*)Dev_DrawPrimitive,(void*)Dev_DrawIndexedPrimitive,
  (void*)Dev3_Stub1/*SetClipStatus*/,(void*)Dev_GetClipStatus,
  (void*)Dev_DrawPrimitiveStrided,(void*)Dev_DrawIndexedPrimitiveStrided,
  (void*)Dev3_DrawPrimitiveVB,(void*)Dev3_DrawIndexedPrimitiveVB,
  (void*)Dev_ComputeSphereVisibility,(void*)Dev3_GetTexture,(void*)Dev3_SetTexture,
  (void*)Dev_GetTextureStageState,(void*)Dev_SetTextureStageState,
  (void*)Dev_ValidateDevice};
