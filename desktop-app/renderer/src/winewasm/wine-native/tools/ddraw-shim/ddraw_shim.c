/* Minimal DirectDraw shim (PE32, freestanding) for Wine-on-wasm.
 * Diablo (1996) loads ddraw.dll dynamically and only needs
 * DirectDrawCreate; Wine's ddraw pulls wined3d->opengl32 whose unix
 * side dlopen()s libGL (stub returns 0) so DllMain fails with
 * STATUS_DLL_INIT_FAILED (HANDOFF 2.118). This shim implements the
 * IDirectDraw / IDirectDrawSurface / IDirectDrawPalette subset that
 * 2D palettized games use, presenting via GDI StretchDIBits.
 * Every entry point logs to ddraw-shim.log in the current directory
 * so the next missing method is visible from a sampler run.
 * No CRT: imports are kernel32/user32/gdi32 only (see build script).
 */
typedef unsigned long DWORD; typedef unsigned short WORD; typedef unsigned char BYTE;
typedef long LONG; typedef int BOOL; typedef void *HANDLE; typedef HANDLE HWND; typedef HANDLE HDC;
typedef long HRESULT; typedef unsigned int UINT;
#define WINAPI __stdcall
#define NULL ((void*)0)
#define DD_OK 0
#define DDERR_UNSUPPORTED ((HRESULT)0x80004001L)
#define DDERR_INVALIDPARAMS ((HRESULT)0x80070057L)
#define DDERR_SURFACELOST ((HRESULT)0x887601C2L)
#define DDSD_CAPS 0x1
#define DDSD_HEIGHT 0x2
#define DDSD_WIDTH 0x4
#define DDSD_PITCH 0x8
#define DDSD_BACKBUFFERCOUNT 0x20
#define DDSD_PIXELFORMAT 0x1000
#define DDSD_LPSURFACE 0x800
#define DDSCAPS_PRIMARYSURFACE 0x200
#define DDSCAPS_BACKBUFFER 0x4
#define DDSCAPS_FLIP 0x10
#define DDSCAPS_COMPLEX 0x8
#define DDSCAPS_OFFSCREENPLAIN 0x40
#define DDPF_RGB 0x40
#define DDPF_PALETTEINDEXED8 0x20
#define DDBLT_COLORFILL 0x400
#define DDBLT_WAIT 0x1000000

__declspec(dllimport) HANDLE WINAPI GetProcessHeap(void);
__declspec(dllimport) void* WINAPI HeapAlloc(HANDLE,DWORD,DWORD);
__declspec(dllimport) BOOL WINAPI HeapFree(HANDLE,DWORD,void*);
__declspec(dllimport) DWORD WINAPI GetTickCount(void);
__declspec(dllimport) HDC WINAPI GetDC(HWND);
__declspec(dllimport) int WINAPI ReleaseDC(HWND,HDC);
__declspec(dllimport) BOOL WINAPI SetWindowTextA(HWND,const char*);
__declspec(dllimport) BOOL WINAPI GetClientRect(HWND,void*);
__declspec(dllimport) int WINAPI StretchDIBits(HDC,int,int,int,int,int,int,int,int,const void*,const void*,UINT,DWORD);
__declspec(dllimport) HDC WINAPI CreateCompatibleDC(HDC);
__declspec(dllimport) HANDLE WINAPI CreateDIBSection(HDC,const void*,UINT,void**,HANDLE,DWORD);
__declspec(dllimport) HANDLE WINAPI SelectObject(HDC,HANDLE);
__declspec(dllimport) BOOL WINAPI DeleteDC(HDC);
__declspec(dllimport) BOOL WINAPI DeleteObject(HANDLE);
__declspec(dllimport) int WINAPI SetStretchBltMode(HDC,int);

static void *memset_(void *d,int c,DWORD n){BYTE*p=d;while(n--)*p++=(BYTE)c;return d;}
static void *memcpy_(void *d,const void *s,DWORD n){BYTE*p=d;const BYTE*q=s;while(n--)*p++=*q++;return d;}
static DWORD strlen_(const char*s){DWORD n=0;while(s[n])n++;return n;}
static void *alloc(DWORD n){void*p=HeapAlloc(GetProcessHeap(),8,n?n:1);return p;}
static void free_(void*p){if(p)HeapFree(GetProcessHeap(),0,p);}

static char g_lastlog[96];
static void logmsg(const char *s){
  /* CreateFileA/W and OutputDebugStringA are aborting stubs in this
   * Wine build (verified diablo13-16), so no file log: keep the last
   * message and show it in the window title from present(). */
  DWORD i=0; while(s[i]&&i<sizeof(g_lastlog)-1){g_lastlog[i]=s[i];i++;}
  g_lastlog[i]=0;
}
static void lognum(const char *pre,LONG v){
  char buf[96];int i=0;DWORD u;int neg=0;
  while(pre[i]){buf[i]=pre[i];i++;}
  if(v<0){neg=1;u=(DWORD)(-v);}else u=(DWORD)v;
  char tmp[16];int t=0;if(!u)tmp[t++]='0';
  while(u){tmp[t++]=(char)('0'+u%10);u/=10;}
  if(neg)buf[i++]='-';
  while(t)buf[i++]=tmp[--t];
  buf[i++]='\n';buf[i]=0;logmsg(buf);
}

typedef struct { LONG left,top,right,bottom; } RECT_;
typedef struct Palette {
  void **vt; LONG ref; DWORD entries[256]; /* PALETTEENTRY packed */
} Palette;
/* Diablo passes palette entries in BGR byte order (byte0=blue), opposite
 * of PALETTEENTRY (peRed,peGreen,peBlue,peFlags): verified 2026-12-18 by
 * drawing the raw entry bytes (entry 196 raw (84,104,252) is the title
 * flame (252,104,84); entry 103 raw (0,0,180) is (180,0,0)) and by a
 * known-palette 8bpp StretchDIBits probe showing Wine GDI is correct.
 * Translate at the shim boundary so internal entries stay PALETTEENTRY;
 * GetEntries swaps back, preserving the caller's round-trip bytes. */
static void pal_copy_swap(DWORD *dst,const DWORD *src,DWORD n){
  DWORD i; for(i=0;i<n;i++){ DWORD e=src[i];
    dst[i]=(e&0xFF00FF00L)|((e&0xFF)<<16)|((e>>16)&0xFF); }
}
typedef struct Surface {
  void **vt; LONG ref; DWORD w,h,pitch,bpp,caps;
  BYTE *pixels; Palette *pal; struct Surface *attached; /* back buffer */
  HDC dc; HANDLE dib; void *dibbits; HANDLE oldobj;
} Surface;
typedef struct DD {
  void **vt; LONG ref; HWND hwnd; DWORD w,h,bpp; Surface *primary;
  DWORD pal_entries[256];
} DD;
static DD *g_dd;
/* DIAG2 temporary counters */
static DWORD dg_present,dg_blt,dg_flip,dg_lock,dg_unlock,dg_setent,dg_getdc,dg_reldc;
static LONG dg_blt_dst[4],dg_blt_src[4],dg_lock_rc[4]; static DWORD dg_blt_flags;
static DWORD dg_hist[16]; /* DIAG7 */
static DWORD dg_creates,dg_create_info[12]; /* DIAG6 */
static BYTE *dg_prev; static DWORD dg_prev_cap,dg_chrows,dg_chbytes,dg_lockcaps; /* DIAG5 */
static DWORD dg_lockdesc; /* DIAG13 */
static DWORD dg_qi[4],dg_qin,dg_enum,dg_getcaps,dg_coop,dg_mode[3],dg_createflags,dg_stub; /* DIAG16 */
static DWORD dg_lock_caller[3],dg_unlock_caller,dg_setent_caller,dg_lock_flags; /* DIAG19 */

/* ---- present: blit an 8bpp (or 32bpp) surface to the window ---- */
static void present(Surface *s){
  if(!g_dd||!g_dd->hwnd||!s||!s->pixels)return;
  /* BITMAPINFOHEADER(40) + 256 RGBQUAD */
  static BYTE bmi[40+256*4];
  memset_(bmi,0,sizeof(bmi));
  DWORD *d=(DWORD*)bmi; WORD *w=(WORD*)bmi;
  d[0]=40; d[1]=s->w; d[2]=(DWORD)(-(LONG)s->h); w[6]=1; w[7]=(WORD)s->bpp;
  if(s->bpp==8){
    DWORD *pal=s->pal?s->pal->entries:g_dd->pal_entries;
    int i; for(i=0;i<256;i++){
      BYTE *q=bmi+40+i*4; DWORD e=pal[i];
      q[0]=(BYTE)(e>>16); q[1]=(BYTE)(e>>8); q[2]=(BYTE)e; q[3]=0;
    }
  }
  RECT_ rc; rc.left=rc.top=rc.right=rc.bottom=0;
  GetClientRect(g_dd->hwnd,&rc);
  int cw=(int)(rc.right-rc.left), ch=(int)(rc.bottom-rc.top);
  if(cw<=0)cw=(int)s->w; if(ch<=0)ch=(int)s->h;
  SetWindowTextA(g_dd->hwnd,g_lastlog);
  HDC dc=GetDC(g_dd->hwnd);
  if(dc){ SetStretchBltMode(dc,3); /* COLORONCOLOR */
    /* Expand 8bpp to 32bpp ourselves so palette byte order is under
     * shim control (title flame red, diablo78). NOTE: the stripe /
     * missing-band artifact is in the surface content itself, not
     * this present path: a synthetic full-surface pattern presents
     * solid (diablo77) and the DIAG12 histogram shows exactly-zero
     * 128-col bands inside s->pixels. Root cause still open. */
    static DWORD *rgb; static DWORD rgb_cap;
    if(rgb_cap<s->w*s->h){ if(rgb)free_(rgb); rgb_cap=s->w*s->h; rgb=alloc(rgb_cap*4); }
    { DWORD *pal=s->pal?s->pal->entries:g_dd->pal_entries; DWORD x,y;

      for(y=0;y<s->h;y++)for(x=0;x<s->w;x++){
        if(s->bpp==8){ DWORD e=pal[s->pixels[y*s->pitch+x]];
          rgb[y*s->w+x]=((e&0xFF)<<16)|(((e>>8)&0xFF)<<8)|((e>>16)&0xFF);
        } else if(s->bpp==32){ rgb[y*s->w+x]=*(DWORD*)(s->pixels+y*s->pitch+x*4);
        } else rgb[y*s->w+x]=0;
      } }
    { static BYTE bmi32[40]; DWORD *d32=(DWORD*)bmi32; WORD *w32=(WORD*)bmi32;
      memset_(bmi32,0,40); d32[0]=40; d32[1]=s->w; d32[2]=(DWORD)(-(LONG)s->h);
      w32[6]=1; w32[7]=32;
      StretchDIBits(dc,0,0,cw,ch,0,0,(int)s->w,(int)s->h,rgb,bmi32,0,0x00CC0020L);
    }
    /* DIAG5 strip */
    dg_present++;
    {
      DWORD vals[28]; int nv=0; DWORD nzrows=0,x,y;
      for(y=0;y<s->h;y++){ int any=0;
        for(x=0;x<s->w;x++) if(s->pixels[y*s->pitch+x]){any=1;break;}
        if(any)nzrows++; }
      if(dg_present<=8){dg_hist[(dg_present-1)*2]=dg_chbytes;dg_hist[(dg_present-1)*2+1]=nzrows;}
      /* DIAG19: caller addrs + lock rect/flags + parity/col blocks */
      vals[nv++]=0xD1A60019L; vals[nv++]=dg_present; vals[nv++]=nzrows;
      vals[nv++]=dg_lock_caller[0]; vals[nv++]=dg_lock_caller[1]; vals[nv++]=dg_lock_caller[2];
      vals[nv++]=dg_unlock_caller; vals[nv++]=dg_setent_caller;
      vals[nv++]=dg_lock_flags; vals[nv++]=dg_lock; vals[nv++]=dg_unlock;
      vals[nv++]=(DWORD)dg_lock_rc[0]; vals[nv++]=(DWORD)dg_lock_rc[1];
      vals[nv++]=(DWORD)dg_lock_rc[2]; vals[nv++]=(DWORD)dg_lock_rc[3];
      vals[nv++]=dg_chrows; vals[nv++]=dg_chbytes;
      { DWORD ev=0,od=0,xx,yy;
        for(yy=0;yy<s->h;yy++){ int any=0;
          for(xx=0;xx<s->w;xx++) if(s->pixels[yy*s->pitch+xx]){any=1;break;}
          if(any){ if(yy&1)od++; else ev++; } }
        vals[nv++]=ev; vals[nv++]=od; }
      { DWORD blk[8]={0,0,0,0,0,0,0,0}; DWORD xx,yy;
        for(yy=0;yy<s->h;yy++)for(xx=0;xx<s->w&&xx<640;xx++)
          if(s->pixels[yy*s->pitch+xx]) blk[xx/80]++;
        { int bi; for(bi=0;bi<8;bi++) vals[nv++]=blk[bi]/256; } }
      while(nv<28)vals[nv++]=0;
      static DWORD strip[128*28]; static BYTE bmi32[40];
      DWORD *d32=(DWORD*)bmi32; WORD *w32=(WORD*)bmi32;
      memset_(bmi32,0,40); d32[0]=40; d32[1]=128; d32[2]=(DWORD)(-28L); w32[6]=1; w32[7]=32;
      int i2,b; for(i2=0;i2<28;i2++)for(b=0;b<32;b++)
        strip[i2*128+b*4]=strip[i2*128+b*4+1]=strip[i2*128+b*4+2]=strip[i2*128+b*4+3]=
          ((vals[i2]>>(31-b))&1)?0x00FFFFFFL:0x00000000L;
      StretchDIBits(dc,0,0,512,224,0,0,128,28,strip,bmi32,0,0x00CC0020L);
    }
    ReleaseDC(g_dd->hwnd,dc);
  }
}

/* ---- Palette ---- */
static HRESULT WINAPI Pal_QI(void*self,const void*iid,void**out){(void)self;(void)iid;if(out)*out=NULL;return DDERR_UNSUPPORTED;}
static DWORD WINAPI Pal_AddRef(void*self){Palette*p=self;return ++p->ref;}
static DWORD WINAPI Pal_Release(void*self){Palette*p=self;if(--p->ref<=0){free_(p);return 0;}return p->ref;}
static HRESULT WINAPI Pal_GetCaps(void*self,DWORD*c){(void)self;if(c)*c=0x44;return DD_OK;} /* DDPCAPS_8BIT|ALLOW256 */
static HRESULT WINAPI Pal_GetEntries(void*self,DWORD f,DWORD base,DWORD n,void*entries){
  Palette*p=self;(void)f; if(!entries)return DDERR_INVALIDPARAMS;
  if(base+n>256)n=256-base; pal_copy_swap((DWORD*)entries,p->entries+base,n); return DD_OK;
}
static HRESULT WINAPI Pal_Initialize(void*self,void*dd,DWORD f,void*e){(void)self;(void)dd;(void)f;(void)e;return DD_OK;}
static HRESULT WINAPI Pal_SetEntries(void*self,DWORD f,DWORD base,DWORD n,void*entries){
  Palette*p=self;(void)f; if(!entries)return DDERR_INVALIDPARAMS;
  if(base+n>256)n=256-base; pal_copy_swap(p->entries+base,(DWORD*)entries,n);
  if(g_dd)pal_copy_swap(g_dd->pal_entries+base,(DWORD*)entries,n);
  dg_setent++; dg_setent_caller=(DWORD)__builtin_return_address(0); lognum("Pal_SetEntries n=",n); return DD_OK;
}
static void *pal_vt[]={(void*)Pal_QI,(void*)Pal_AddRef,(void*)Pal_Release,
  (void*)Pal_GetCaps,(void*)Pal_GetEntries,(void*)Pal_Initialize,(void*)Pal_SetEntries};

/* ---- Surface ---- */
static void fill_desc(Surface*s,BYTE*desc){
  DWORD *d=(DWORD*)desc; DWORD sz=d[0]; if(sz>108)sz=108;
  memset_(desc,0,sz); d[0]=sz;
  d[1]=DDSD_CAPS|DDSD_HEIGHT|DDSD_WIDTH|DDSD_PITCH|DDSD_PIXELFORMAT|DDSD_LPSURFACE;
  d[2]=s->h; d[3]=s->w; d[4]=s->pitch;
  d[9]=(DWORD)s->pixels;
  DWORD *pf=d+18; pf[0]=32; pf[1]=DDPF_RGB|(s->bpp==8?DDPF_PALETTEINDEXED8:0);
  pf[3]=s->bpp;
  if(s->bpp==32){pf[4]=0x00FF0000;pf[5]=0x0000FF00;pf[6]=0x000000FF;}
  if(s->bpp==16){pf[4]=0xF800;pf[5]=0x07E0;pf[6]=0x001F;}
  d[26]=s->caps;
}
static HRESULT WINAPI Surf_QI(void*self,const void*iid,void**out){(void)self;(void)iid;if(out)*out=NULL;return DDERR_UNSUPPORTED;}
static DWORD WINAPI Surf_AddRef(void*self){Surface*s=self;return ++s->ref;}
static DWORD WINAPI Surf_Release(void*self){Surface*s=self;lognum("Surf_Release ref=",s->ref-1);
  if(--s->ref<=0){free_(s->pixels);free_(s);return 0;}return s->ref;}
static HRESULT WINAPI Surf_AddAttached(void*self,void*att){Surface*s=self;s->attached=att;return DD_OK;}
static HRESULT WINAPI Surf_Stub(void*self){(void)self;logmsg("Surf stub called\n");return DD_OK;}
static HRESULT WINAPI Surf_Blt(void*self,RECT_*dst,void*src,RECT_*srcrect,DWORD flags,void*fx){
  Surface*s=self; Surface*ss=src;
  dg_blt++; dg_blt_flags=flags; if(dst){dg_blt_dst[0]=dst->left;dg_blt_dst[1]=dst->top;dg_blt_dst[2]=dst->right;dg_blt_dst[3]=dst->bottom;} if(srcrect){dg_blt_src[0]=srcrect->left;dg_blt_src[1]=srcrect->top;dg_blt_src[2]=srcrect->right;dg_blt_src[3]=srcrect->bottom;} lognum("Surf_Blt flags=",(LONG)flags);
  if(flags&DDBLT_COLORFILL){
    DWORD color=fx?((DWORD*)fx)[20]:0; /* DDBLTFX.dwFillColor offset 80 */
    DWORD x,y; DWORD bytes=s->bpp/8;
    DWORD x0=dst?dst->left:0,y0=dst?dst->top:0,x1=dst?dst->right:s->w,y1=dst?dst->bottom:s->h;
    for(y=y0;y<y1&&y<s->h;y++)for(x=x0;x<x1&&x<s->w;x++)
      memcpy_(s->pixels+y*s->pitch+x*bytes,&color,bytes);
    return DD_OK;
  }
  if(!ss)return DDERR_INVALIDPARAMS;
  DWORD sx=srcrect?srcrect->left:0, sy=srcrect?srcrect->top:0;
  DWORD sw=srcrect?(srcrect->right-srcrect->left):ss->w;
  DWORD sh=srcrect?(srcrect->bottom-srcrect->top):ss->h;
  DWORD dx=dst?dst->left:0, dy=dst?dst->top:0;
  DWORD dw=dst?(dst->right-dst->left):sw, dh=dst?(dst->bottom-dst->top):sh;
  DWORD bytes=s->bpp/8; if(bytes!=ss->bpp/8)return DDERR_UNSUPPORTED;
  DWORD x,y;
  for(y=0;y<dh;y++){ DWORD yy=dy+y; if(yy>=s->h)break;
    DWORD srcy=sy+(sh?y*sh/dh:0); if(srcy>=ss->h)break;
    if(dw==sw){ DWORD n=sw; if(dx+n>s->w)n=s->w-dx;
      memcpy_(s->pixels+yy*s->pitch+dx*bytes,ss->pixels+srcy*ss->pitch+sx*bytes,n*bytes);
    } else for(x=0;x<dw;x++){ DWORD xx=dx+x; if(xx>=s->w)break;
      DWORD srcx=sx+(sw?x*sw/dw:0); if(srcx>=ss->w)break;
      memcpy_(s->pixels+yy*s->pitch+xx*bytes,ss->pixels+srcy*ss->pitch+srcx*bytes,bytes);
    }
  }
  if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s);
  return DD_OK;
}
static HRESULT WINAPI Surf_BltFast(void*self,DWORD dx,DWORD dy,void*src,RECT_*srcrect,DWORD trans){
  RECT_ dst; Surface*ss=src; (void)trans;
  dst.left=dx;dst.top=dy;
  dst.right=dx+(srcrect?srcrect->right-srcrect->left:ss->w);
  dst.bottom=dy+(srcrect?srcrect->bottom-srcrect->top:ss->h);
  return Surf_Blt(self,&dst,src,srcrect,0,NULL);
}
static HRESULT WINAPI Surf_Flip(void*self,void*target,DWORD flags){
  Surface*s=self;(void)target;(void)flags;
  Surface *back=s->attached;
  dg_flip++; logmsg("Surf_Flip\n");
  if(back&&back->pixels&&s->pixels){
    DWORD n=s->pitch*s->h; if(back->pitch*back->h<n)n=back->pitch*back->h;
    memcpy_(s->pixels,back->pixels,n);
  }
  present(s); return DD_OK;
}
static HRESULT WINAPI Surf_GetAttached(void*self,void*caps,void**out){
  Surface*s=self;(void)caps;
  if(!out)return DDERR_INVALIDPARAMS;
  if(s->attached){s->attached->ref++;*out=s->attached;return DD_OK;}
  *out=NULL; return DDERR_UNSUPPORTED;
}
static HRESULT WINAPI Surf_GetCaps(void*self,void*caps){Surface*s=self;if(caps)*(DWORD*)caps=s->caps;return DD_OK;}
static HRESULT WINAPI Surf_GetDC(void*self,HDC*out){
  Surface*s=self; dg_getdc++; logmsg("Surf_GetDC\n");
  if(!out)return DDERR_INVALIDPARAMS;
  static BYTE bmi[40+256*4]; memset_(bmi,0,sizeof(bmi));
  DWORD*d=(DWORD*)bmi; WORD*w=(WORD*)bmi;
  d[0]=40;d[1]=s->w;d[2]=(DWORD)(-(LONG)s->h);w[6]=1;w[7]=32;
  s->dc=CreateCompatibleDC(NULL);
  s->dib=CreateDIBSection(s->dc,bmi,0,&s->dibbits,NULL,0);
  s->oldobj=SelectObject(s->dc,s->dib);
  /* seed DIB from surface (8bpp via palette, 32bpp copy) */
  if(s->dibbits){
    DWORD x,y; DWORD *pal=s->pal?s->pal->entries:(g_dd?g_dd->pal_entries:NULL);
    for(y=0;y<s->h;y++)for(x=0;x<s->w;x++){
      DWORD *px=(DWORD*)((BYTE*)s->dibbits+y*s->w*4+x*4);
      if(s->bpp==8&&pal){DWORD e=pal[s->pixels[y*s->pitch+x]];
        *px=((e&0xFF)<<16)|((e>>8&0xFF)<<8)|((e>>16)&0xFF);}
      else if(s->bpp==32)*px=*(DWORD*)(s->pixels+y*s->pitch+x*4);
    }
  }
  *out=s->dc; return DD_OK;
}
static HRESULT WINAPI Surf_ReleaseDC(void*self,HDC dc){
  Surface*s=self;(void)dc; dg_reldc++; logmsg("Surf_ReleaseDC\n");
  if(s->dibbits&&s->bpp==8){
    /* map back: nearest palette entry (exact match fast path) */
    DWORD *pal=s->pal?s->pal->entries:(g_dd?g_dd->pal_entries:NULL);
    DWORD x,y;
    for(y=0;y<s->h;y++)for(x=0;x<s->w;x++){
      DWORD px=*(DWORD*)((BYTE*)s->dibbits+y*s->w*4+x*4);
      int r=(px>>16)&0xFF,g=(px>>8)&0xFF,b=px&0xFF,best=0,bd=1<<30,i;
      if(pal)for(i=0;i<256;i++){DWORD e=pal[i];
        int dr=r-(int)(e&0xFF),dg=g-(int)((e>>8)&0xFF),db=b-(int)((e>>16)&0xFF);
        int dd=dr*dr+dg*dg+db*db; if(dd<bd){bd=dd;best=i;if(!dd)break;}}
      s->pixels[y*s->pitch+x]=(BYTE)best;
    }
  } else if(s->dibbits&&s->bpp==32){
    DWORD y; for(y=0;y<s->h;y++)memcpy_(s->pixels+y*s->pitch,(BYTE*)s->dibbits+y*s->w*4,s->w*4);
  }
  if(s->dc){SelectObject(s->dc,s->oldobj);DeleteDC(s->dc);s->dc=NULL;}
  if(s->dib){DeleteObject(s->dib);s->dib=NULL;}
  if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s);
  return DD_OK;
}
static HRESULT WINAPI Surf_GetPalette(void*self,void**out){Surface*s=self;
  if(!out)return DDERR_INVALIDPARAMS; if(s->pal)s->pal->ref++; *out=s->pal; return DD_OK;}
static HRESULT WINAPI Surf_GetPixelFormat(void*self,void*pf){
  Surface*s=self; DWORD*d=pf; if(!d)return DDERR_INVALIDPARAMS;
  DWORD sz=d[0]; memset_(d,0,sz>32?32:sz); d[0]=32;
  d[1]=DDPF_RGB|(s->bpp==8?DDPF_PALETTEINDEXED8:0); d[3]=s->bpp;
  if(s->bpp==32){d[4]=0x00FF0000;d[5]=0x0000FF00;d[6]=0x000000FF;}
  if(s->bpp==16){d[4]=0xF800;d[5]=0x07E0;d[6]=0x001F;}
  return DD_OK;
}
static HRESULT WINAPI Surf_GetSurfaceDesc(void*self,void*desc){
  if(!desc)return DDERR_INVALIDPARAMS; fill_desc(self,desc); return DD_OK;
}
static HRESULT WINAPI Surf_IsLost(void*self){(void)self;return DD_OK;}
static HRESULT WINAPI Surf_Lock(void*self,RECT_*rc,void*desc,DWORD flags,HANDLE ev){
  Surface*s=self;(void)rc;(void)flags;(void)ev;
  if(!desc)return DDERR_INVALIDPARAMS;
  dg_lock++; dg_lockcaps=s->caps; dg_lockdesc=((DWORD*)desc)[0]; dg_lock_flags=flags;
  { DWORD ca=(DWORD)__builtin_return_address(0); int ci,seen=0;
    for(ci=0;ci<3;ci++) if(dg_lock_caller[ci]==ca)seen=1;
    if(!seen) for(ci=0;ci<3;ci++) if(!dg_lock_caller[ci]){dg_lock_caller[ci]=ca;break;} } if(rc){dg_lock_rc[0]=rc->left;dg_lock_rc[1]=rc->top;dg_lock_rc[2]=rc->right;dg_lock_rc[3]=rc->bottom;}
  if(dg_prev_cap<s->pitch*s->h){ if(dg_prev)free_(dg_prev); dg_prev_cap=s->pitch*s->h; dg_prev=alloc(dg_prev_cap); }
  memcpy_(dg_prev,s->pixels,s->pitch*s->h);
  fill_desc(s,desc); return DD_OK;
}
static HRESULT WINAPI Surf_Restore(void*self){(void)self;return DD_OK;}
static HRESULT WINAPI Surf_SetPalette(void*self,void*pal){Surface*s=self;s->pal=pal;
  logmsg("Surf_SetPalette\n"); return DD_OK;}
static HRESULT WINAPI Surf_Unlock(void*self,void*rc){
  Surface*s=self;(void)rc; dg_unlock++; dg_unlock_caller=(DWORD)__builtin_return_address(0);
  if(dg_prev&&dg_prev_cap>=s->pitch*s->h){ DWORD x,y; dg_chrows=0; dg_chbytes=0;
    for(y=0;y<s->h;y++){ int any=0;
      for(x=0;x<s->pitch;x++) if(s->pixels[y*s->pitch+x]!=dg_prev[y*s->pitch+x]){any=1;dg_chbytes++;}
      if(any)dg_chrows++; } }
  if(s->caps&DDSCAPS_PRIMARYSURFACE)present(s);
  return DD_OK;
}
static void *surf_vt[]={
 (void*)Surf_QI,(void*)Surf_AddRef,(void*)Surf_Release,
 (void*)Surf_AddAttached,(void*)Surf_Stub/*AddOverlayDirtyRect*/,
 (void*)Surf_Blt,(void*)Surf_Stub/*BltBatch*/,(void*)Surf_BltFast,
 (void*)Surf_Stub/*DeleteAttachedSurface*/,(void*)Surf_Stub/*EnumAttached*/,
 (void*)Surf_Stub/*EnumOverlayZOrders*/,(void*)Surf_Flip,
 (void*)Surf_GetAttached,(void*)Surf_Stub/*GetBltStatus*/,(void*)Surf_GetCaps,
 (void*)Surf_Stub/*GetClipper*/,(void*)Surf_Stub/*GetColorKey*/,(void*)Surf_GetDC,
 (void*)Surf_Stub/*GetFlipStatus*/,(void*)Surf_Stub/*GetOverlayPosition*/,
 (void*)Surf_GetPalette,(void*)Surf_GetPixelFormat,(void*)Surf_GetSurfaceDesc,
 (void*)Surf_Stub/*Initialize*/,(void*)Surf_IsLost,(void*)Surf_Lock,
 (void*)Surf_ReleaseDC,(void*)Surf_Restore,(void*)Surf_Stub/*SetClipper*/,
 (void*)Surf_Stub/*SetColorKey*/,(void*)Surf_Stub/*SetOverlayPosition*/,
 (void*)Surf_SetPalette,(void*)Surf_Unlock,(void*)Surf_Stub/*UpdateOverlay*/,
 (void*)Surf_Stub/*UpdateOverlayDisplay*/,(void*)Surf_Stub/*UpdateOverlayZOrder*/};

/* ---- DirectDraw ---- */
static Surface *new_surface(DWORD w,DWORD h,DWORD bpp,DWORD caps){
  Surface*s=alloc(sizeof(Surface)); memset_(s,0,sizeof(*s));
  s->vt=surf_vt; s->ref=1; s->w=w; s->h=h; s->bpp=bpp; s->caps=caps;
  /* pitch = row bytes (640 for 640x480x8). A/B 2026-12-18: pitch 768
   * (padded) and 640 both striped under 8bpp present; stripes were
   * the GDI 8bpp StretchDIBits path, not pitch (see present()). */
  s->pitch=((w*(bpp/8))+3)&~3;
  /* DIAG13: 256KB zeroed guard after pixels; present() histograms it
   * to detect writes past pitch*h (assumed-pitch overflow). */
  s->pixels=alloc(s->pitch*h+262144);
  memset_(s->pixels,0,s->pitch*h+262144);
  return s;
}
static HRESULT WINAPI DD_QI(void*self,const void*iid,void**out){
  /* accept any IID: games QI for IDirectDraw2/4/7 and use the same
   * leading vtable slots; extra slots beyond IDirectDraw are not
   * provided, so log it. */
  if(iid&&dg_qin<4)dg_qi[dg_qin++]=((DWORD*)iid)[0];
  logmsg("DD_QueryInterface (returning same object)\n");
  if(!out)return DDERR_INVALIDPARAMS; ((DD*)self)->ref++; *out=self; return DD_OK;
}
static DWORD WINAPI DD_AddRef(void*self){DD*d=self;return ++d->ref;}
static DWORD WINAPI DD_Release(void*self){DD*d=self;lognum("DD_Release ref=",d->ref-1);
  if(--d->ref<=0){if(g_dd==d)g_dd=NULL;free_(d);return 0;}return d->ref;}
static HRESULT WINAPI DD_Stub(void*self){(void)self;dg_stub++;logmsg("DD stub called\n");return DD_OK;}
static HRESULT WINAPI DD_CreatePalette(void*self,DWORD flags,void*entries,void**out,void*unk){
  (void)self;(void)flags;(void)unk; logmsg("DD_CreatePalette\n");
  if(!out)return DDERR_INVALIDPARAMS;
  Palette*p=alloc(sizeof(Palette)); memset_(p,0,sizeof(*p));
  p->vt=pal_vt; p->ref=1;
  if(entries)pal_copy_swap(p->entries,(DWORD*)entries,256);
  if(g_dd&&entries)pal_copy_swap(g_dd->pal_entries,(DWORD*)entries,256);
  *out=p; return DD_OK;
}
static HRESULT WINAPI DD_CreateSurface(void*self,void*desc,void**out,void*unk){
  DD*d=self;(void)unk;
  if(!desc||!out)return DDERR_INVALIDPARAMS;
  DWORD *dd=desc; DWORD flags=dd[1], caps=dd[26]; dg_createflags=flags;
  DWORD w=(flags&DDSD_WIDTH)?dd[3]:d->w;
  DWORD h=(flags&DDSD_HEIGHT)?dd[2]:d->h;
  DWORD bpp=d->bpp?d->bpp:8;
  if(flags&DDSD_PIXELFORMAT){DWORD pf_bpp=dd[18+3]; if(pf_bpp)bpp=pf_bpp;}
  lognum("DD_CreateSurface caps=",(LONG)caps);
  lognum("  w=",w); lognum("  h=",h); lognum("  bpp=",bpp);
  Surface*s=new_surface(w,h,bpp,caps);
  if(dg_creates<4){dg_create_info[dg_creates*3]=w;dg_create_info[dg_creates*3+1]=h;dg_create_info[dg_creates*3+2]=caps;}
  dg_creates++;
  if(caps&DDSCAPS_PRIMARYSURFACE){
    d->primary=s;
    DWORD back=(flags&DDSD_BACKBUFFERCOUNT)?dd[5]:0;
    lognum("  backbuffers=",back);
    if(back>0){
      Surface*b=new_surface(w,h,bpp,DDSCAPS_BACKBUFFER);
      s->attached=b; /* ref held by primary; GetAttachedSurface AddRefs */
    }
  }
  *out=s; return DD_OK;
}
static HRESULT WINAPI DD_EnumDisplayModes(void*self,DWORD flags,void*desc,void*ctx,void*cb){
  (void)self;(void)flags;(void)desc;(void)ctx;(void)cb; dg_enum++;
  logmsg("DD_EnumDisplayModes (none reported)\n"); return DD_OK;
}
static HRESULT WINAPI DD_GetCaps(void*self,void*drv,void*hel){
  (void)self; dg_getcaps++; logmsg("DD_GetCaps\n");
  if(drv){DWORD*d=drv;DWORD sz=d[0];memset_(d,0,sz>380?380:sz);d[0]=sz;
    d[1]=0x00000001|0x00000040|0x00000200; /* DDSCAPS? caps: BLT|... */ }
  if(hel){DWORD*d=hel;DWORD sz=d[0];memset_(d,0,sz>380?380:sz);d[0]=sz;}
  return DD_OK;
}
static HRESULT WINAPI DD_GetDisplayMode(void*self,void*desc){
  DD*d=self; if(!desc)return DDERR_INVALIDPARAMS;
  Surface tmp; memset_(&tmp,0,sizeof(tmp));
  tmp.w=d->w?d->w:640; tmp.h=d->h?d->h:480; tmp.bpp=d->bpp?d->bpp:8;
  tmp.pitch=tmp.w*(tmp.bpp/8); fill_desc(&tmp,desc); return DD_OK;
}
static HRESULT WINAPI DD_GetGDISurface(void*self,void**out){
  DD*d=self; if(!out)return DDERR_INVALIDPARAMS;
  if(d->primary)d->primary->ref++; *out=d->primary; return DD_OK;
}
static HRESULT WINAPI DD_GetScanLine(void*self,DWORD*line){(void)self;if(line)*line=0;return DD_OK;}
static HRESULT WINAPI DD_GetVerticalBlankStatus(void*self,BOOL*inblank){
  (void)self; if(inblank)*inblank=1; return DD_OK;
}
static HRESULT WINAPI DD_RestoreDisplayMode(void*self){(void)self;logmsg("DD_RestoreDisplayMode\n");return DD_OK;}
static HRESULT WINAPI DD_SetCooperativeLevel(void*self,HWND hwnd,DWORD flags){
  DD*d=self; d->hwnd=hwnd; dg_coop=flags; lognum("DD_SetCooperativeLevel flags=",(LONG)flags); return DD_OK;
}
static HRESULT WINAPI DD_SetDisplayMode(void*self,DWORD w,DWORD h,DWORD bpp){
  DD*d=self; d->w=w;d->h=h;d->bpp=bpp; dg_mode[0]=w;dg_mode[1]=h;dg_mode[2]=bpp;
  lognum("DD_SetDisplayMode w=",w);lognum("  h=",h);lognum("  bpp=",bpp);
  return DD_OK;
}
static HRESULT WINAPI DD_WaitForVerticalBlank(void*self,DWORD flags,HANDLE ev){
  (void)self;(void)flags;(void)ev; return DD_OK;
}
static void *dd_vt[]={
 (void*)DD_QI,(void*)DD_AddRef,(void*)DD_Release,
 (void*)DD_Stub/*Compact*/,(void*)DD_Stub/*CreateClipper*/,
 (void*)DD_CreatePalette,(void*)DD_CreateSurface,
 (void*)DD_Stub/*DuplicateSurface*/, (void*)DD_EnumDisplayModes,
 (void*)DD_Stub/*EnumSurfaces*/,(void*)DD_Stub/*FlipToGDISurface*/,
 (void*)DD_GetCaps,(void*)DD_GetDisplayMode,(void*)DD_Stub/*GetFourCCCodes*/,
 (void*)DD_GetGDISurface,(void*)DD_Stub/*GetMonitorFrequency*/,
 (void*)DD_GetScanLine,(void*)DD_GetVerticalBlankStatus,
 (void*)DD_Stub/*Initialize*/,(void*)DD_RestoreDisplayMode,
 (void*)DD_SetCooperativeLevel,(void*)DD_SetDisplayMode,
 (void*)DD_WaitForVerticalBlank};

HRESULT WINAPI DirectDrawCreate(void*guid,void**out,void*unk){
  (void)guid;(void)unk; logmsg("DirectDrawCreate\n");
  if(!out)return DDERR_INVALIDPARAMS;
  DD*d=alloc(sizeof(DD)); memset_(d,0,sizeof(*d));
  d->vt=dd_vt; d->ref=1; d->w=640;d->h=480;d->bpp=8;
  g_dd=d; *out=d; return DD_OK;
}
HRESULT WINAPI DirectDrawCreateEx(void*guid,void**out,const void*iid,void*unk){
  (void)iid; return DirectDrawCreate(guid,out,unk);
}
HRESULT WINAPI DirectDrawEnumerateA(void*cb,void*ctx){(void)cb;(void)ctx;return DD_OK;}
HRESULT WINAPI DirectDrawEnumerateW(void*cb,void*ctx){(void)cb;(void)ctx;return DD_OK;}
BOOL WINAPI DllMain(HANDLE inst,DWORD reason,void*res){
  (void)inst;(void)res;
  if(reason==1)logmsg("ddraw shim DllMain attach\n");
  return 1;
}
