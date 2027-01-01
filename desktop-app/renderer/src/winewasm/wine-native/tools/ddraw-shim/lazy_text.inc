/* ---- GetDC 免整張讀回：遊戲每格用 GDI 寫幾行字，就為了這幾行字把整張畫面讀回再傳上去 ----
 * 畫面只在顯示卡上時，GetDC 先不同步（g_lazy），改攔主程式匯入的函式：
 *   ExtTextOutA／TextOutA 透明寫字 → 在暫存點陣區做成濃度圖，交給顯示卡照表混色（內容、字型、顏色相同就沿用）；
 *   只改裝置內容狀態或量字寬的 → 直接放行；其他任何匯入函式 → 先整張同步再執行（lazy_stub）。
 * 做不到（太長、對齊方式不同、顯示卡拒絕）也是先同步再走原路，結果與以前相同。 */
#define LAZY_QUERY 2u
static Surface *g_lazy; static DWORD g_exe,g_exe_end; static int g_hook; /* 0 未裝 1 可用 -1 不用 */
static int (WINAPI *p_VirtualProtect)(void*,DWORD,DWORD,DWORD*); static void*(WINAPI *p_VirtualAlloc)(void*,DWORD,DWORD,DWORD);
static HANDLE (WINAPI *p_GetCurrentObject)(HDC,UINT); static int (WINAPI *p_GetObjectA)(HANDLE,int,void*); static DWORD (WINAPI *p_GetObjectType)(HANDLE);
static int (WINAPI *p_GetBkMode)(HDC); static int (WINAPI *p_SetBkMode)(HDC,int); static DWORD (WINAPI *p_GetTextColor)(HDC); static DWORD (WINAPI *p_SetTextColor)(HDC,DWORD);
static BOOL (WINAPI *p_ExtTextOutA)(HDC,int,int,UINT,const void*,const char*,UINT,const int*); static BOOL (WINAPI *p_TextOutA)(HDC,int,int,const char*,int);
static BOOL (WINAPI *p_GetTextExtentPoint32A)(HDC,const char*,int,LONG*); static void*(WINAPI *p_GetProcAddress)(void*,const char*);

static void __cdecl lazy_sync(void){ Surface*s=g_lazy; g_lazy=NULL; if(s)gpu_sync(s); }

#define TXT_MAGIC 0x54415253u     /* 'SRAT'：照對照表混色的文字 */
#define TXT_N 64
#define TXT_LEN 200
#define TXT_W 1024
#define TXT_H 192
#define CLS_MAX 24
/* 一種文字顏色的混色對照：反鋸齒的字，邊緣像素的結果只看「濃度級」與背景值。濃度級用「底色全黑、全白的結果」分類，
 * 每級對 64 種底色各實際畫一次，記下 背景通道值→結果通道值（紅 32、綠 64、藍 32）。顯示卡照表算，不必讀回背景。 */
typedef struct { DWORD used,color,id; int n; WORD a[CLS_MAX],b[CLS_MAX]; BYTE t[CLS_MAX][128]; } Lut;
typedef struct { DWORD used,color,n,id; int bad,ox,oy; DWORD w,h; Lut*lut; BYTE*px; BYTE font[60]; char s[TXT_LEN]; } Txt;
static Txt g_txt[TXT_N]; static Lut g_lut[16]; static DWORD g_txt_tick,g_txt_id,g_lut_t; static HDC g_sc; static WORD*g_sbits; static HANDLE g_sdib;
static int mem_eq(const void*a,const void*b,DWORD n){ const BYTE*p=a,*q=b; while(n--)if(*p++!=*q++)return 0; return 1; }
static void txt_pass(const Txt*t,DWORD W,DWORD H,DWORD pad,DWORD bg){ DWORD y; bg|=bg<<16;
  for(y=0;y<H;y++)fill_pat((BYTE*)(g_sbits+y*TXT_W),bg,W*2);
  p_ExtTextOutA(g_sc,(int)pad,(int)pad,0,NULL,t->s,t->n,NULL); }
/* 回 0＝這次先走原路（不記住）；做好或確定做不到（bad）回 1 */
static int txt_render(Txt*t,HANDLE font){
  LONG sz[2]={0,0}; DWORD W,H,x,y,x0,y0,x1=0,y1=0,pad,i; int any=0,k,old; HANDLE of; WORD*a=NULL,*b; BYTE*cl=NULL; Lut*L=NULL,*v=&g_lut[0];
  t->bad=1; t->px=NULL;
  if(!g_sc){ static BYTE bmi[52]; DWORD*d=(DWORD*)bmi; WORD*w=(WORD*)bmi; void*bits=NULL; HDC dc=CreateCompatibleDC(NULL); if(!dc)return 1;
    memset_(bmi,0,sizeof(bmi)); d[0]=40; d[1]=TXT_W; d[2]=(DWORD)-(LONG)TXT_H; w[6]=1; w[7]=16; d[4]=3; d[10]=0xF800; d[11]=0x07E0; d[12]=0x001F;
    g_sdib=CreateDIBSection(dc,bmi,0,&bits,NULL,0); if(!g_sdib||!bits){ DeleteDC(dc); return 1; }
    SelectObject(dc,g_sdib); g_sbits=bits; p_SetBkMode(dc,1); g_sc=dc; }
  for(i=0;i<16;i++){ if(g_lut[i].used&&g_lut[i].color==t->color){ L=&g_lut[i]; break; } if(g_lut[i].used<v->used)v=&g_lut[i]; }
  if(!L){ DWORD now=GetTickCount(); if(g_lut_t&&now-g_lut_t<200)return 0; g_lut_t=now|1; /* 顏色一直變（淡入淡出）時不要每格都重建對照表 */
    L=v; if(L->used)for(i=0;i<TXT_N;i++)if(g_txt[i].lut==L){ g_txt[i].used=0; g_txt[i].n=0; g_txt[i].lut=NULL; }
    L->n=0; L->color=t->color; L->id=++g_txt_id; }
  L->used=++g_txt_tick;
  of=SelectObject(g_sc,font); p_SetTextColor(g_sc,t->color);
  if(!p_GetTextExtentPoint32A(g_sc,t->s,(int)t->n,sz)||sz[0]<0||sz[1]<=0||sz[1]>64)goto out;
  pad=(DWORD)sz[1]; W=(DWORD)sz[0]+2*pad; H=3*pad; if(W>TXT_W||H>TXT_H)goto out;
  a=alloc(W*H*4); cl=alloc(W*H); if(!a||!cl)goto out; b=a+W*H;
  txt_pass(t,W,H,pad,0); for(y=0;y<H;y++)memcpy_(a+y*W,g_sbits+y*TXT_W,W*2);
  txt_pass(t,W,H,pad,0xFFFF); for(y=0;y<H;y++)memcpy_(b+y*W,g_sbits+y*TXT_W,W*2);
  x0=W; y0=H; old=L->n;
  for(y=0;y<H;y++)for(x=0;x<W;x++){ WORD p=a[y*W+x],q=b[y*W+x]; if(p==0&&q==0xFFFF)continue;
    if(!x||!y||x==W-1||y==H-1)goto out;
    for(k=0;k<L->n&&(L->a[k]!=p||L->b[k]!=q);k++){}
    if(k==L->n){ if(k==CLS_MAX){ L->n=old; goto out; } L->a[k]=p; L->b[k]=q; L->n++; }
    cl[y*W+x]=(BYTE)(k+1); any=1; if(x<x0)x0=x; if(x>=x1)x1=x+1; if(y<y0)y0=y; if(y>=y1)y1=y+1; }
  if(L->n>old){ static BYTE seen[CLS_MAX]; /* 沒見過的濃度級：對每種底色實際畫一次；同級像素與兩次紅藍必須完全一致，否則不用 */
    for(i=0;i<64;i++){ DWORD r=i>>1; memset_(seen,0,CLS_MAX); txt_pass(t,W,H,pad,(r<<11)|(i<<5)|r);
      for(y=y0;y<y1;y++)for(x=x0;x<x1;x++){ k=cl[y*W+x]-1; if(k<old)continue;
        { WORD p=g_sbits[y*TXT_W+x]; BYTE R=(BYTE)(p>>11),G=(BYTE)((p>>5)&63),B=(BYTE)(p&31),*T=L->t[k];
          if(!seen[k]){ seen[k]=1; if((i&1)&&(T[r]!=R||T[96+r]!=B)){ L->n=old; goto out; } T[r]=R; T[32+i]=G; T[96+r]=B; }
          else if(T[r]!=R||T[32+i]!=G||T[96+r]!=B){ L->n=old; goto out; } } } }
    L->id=++g_txt_id; }
  t->bad=0; t->lut=L; t->w=t->h=0;
  if(any){ t->w=x1-x0; t->h=y1-y0; t->ox=(int)x0-(int)pad; t->oy=(int)y0-(int)pad; t->id=++g_txt_id;
    t->px=alloc(t->w*t->h); if(!t->px)t->bad=1; else for(y=0;y<t->h;y++)memcpy_(t->px+y*t->w,cl+(y0+y)*W+x0,t->w); }
out:
  SelectObject(g_sc,of); free_(a); free_(cl); return 1; }
static int txt_draw(Surface*s,HDC dc,int x,int y,const char*str,DWORD n){
  static BYTE f[60]; static DWORD g[17]; DWORD i,color; Txt*t=NULL,*v=&g_txt[0]; HANDLE font; int sx=0,sy=0,w,h;
  if(!n)return 1;
  if(n>TXT_LEN||p_GetBkMode(dc)!=1||p_GetCurrentObject(dc,7/*OBJ_BITMAP*/)!=s->cdib)return 0;
  font=p_GetCurrentObject(dc,6/*OBJ_FONT*/); memset_(f,0,60); if(!font||p_GetObjectA(font,60,f)<=0)return 0;
  for(i=28;i<60&&f[i];i++){} for(;i<60;i++)f[i]=0; /* 字型名稱結尾後的雜值不比 */
  color=p_GetTextColor(dc);
  for(i=0;i<TXT_N;i++){ Txt*e=&g_txt[i]; if(e->used&&e->n==n&&e->color==color&&mem_eq(e->s,str,n)&&mem_eq(e->font,f,60)){ t=e; break; } if(e->used<v->used)v=e; }
  if(!t){ t=v; free_(t->px); memset_(t,0,sizeof(*t)); t->n=n; t->color=color; memcpy_(t->s,str,n); memcpy_(t->font,f,60);
    if(!txt_render(t,font)){ t->n=0; return 0; } }
  t->used=++g_txt_tick; if(t->bad)return 0; if(!t->w)return 1;
  x+=t->ox; y+=t->oy; w=(int)t->w; h=(int)t->h;
  if(x<0){ sx=-x; w+=x; x=0; } if(y<0){ sy=-y; h+=y; y=0; }
  if(x+w>(int)s->w)w=(int)s->w-x; if(y+h>(int)s->h)h=(int)s->h-y; if(w<=0||h<=0)return 1;
  g[0]=(DWORD)t->px; g[1]=t->w; g[2]=t->h; g[3]=t->id; g[4]=(DWORD)t->lut->t; g[5]=(DWORD)t->lut->n; g[6]=t->lut->id; g[7]=(DWORD)s->pixels; g[8]=s->w; g[9]=s->h; g[10]=s->pitch;
  g[11]=(DWORD)sx; g[12]=(DWORD)sy; g[13]=(DWORD)x; g[14]=(DWORD)y; g[15]=(DWORD)w; g[16]=(DWORD)h; t->lut->used=g_txt_tick;
  ring_flush(); /* 排隊中的搬移（文字底框之類）要先畫，不然晚一步執行會把字蓋掉 */
  return HOST_CALL(TXT_MAGIC,g)==1; }
#ifdef LAZY_VERIFY /* 驗證版：快速路徑畫完讀回，和「同一張底圖上照原路寫字」整張比對，結果印到標準輸出 */
static DWORD lv_n,lv_bad,lv_px,lv_slow;
static int txt_draw_v(Surface*s,HDC dc,int x,int y,const char*str,DWORD n){
  static HDC vd; static WORD*vb; static HANDLE vi; static DWORD vw,vh; DWORD i,d=0,y; int r; HANDLE of;
  if(!vd||vw!=s->w||vh!=s->h){ static BYTE bmi[52]; DWORD*b=(DWORD*)bmi; WORD*w=(WORD*)bmi; void*bits=NULL;
    if(vd){ DeleteDC(vd); DeleteObject(vi); vd=NULL; vb=NULL; vi=NULL; }
    vd=CreateCompatibleDC(NULL); b[0]=40; b[1]=s->w; b[2]=(DWORD)-(LONG)s->h; w[6]=1; w[7]=16; b[4]=3; b[10]=0xF800; b[11]=0x07E0; b[12]=0x1F; vi=CreateDIBSection(vd,bmi,0,&bits,NULL,0); SelectObject(vd,vi); vb=bits; vw=s->w; vh=s->h; }
  if(!vb)return 0;
  /* 點陣區列寬是 w*2，表面 pitch 可能有填充：逐列複製，整塊複製會寫出點陣區 */
  gpu_sync(s); for(y=0;y<s->h;y++)memcpy_((BYTE*)vb+y*s->w*2,s->pixels+y*s->pitch,s->w*2); r=txt_draw(s,dc,x,y,str,n);
  if(!r){ lv_slow++; } else { of=SelectObject(vd,p_GetCurrentObject(dc,6)); p_SetBkMode(vd,1); p_SetTextColor(vd,p_GetTextColor(dc)); p_ExtTextOutA(vd,x,y,0,NULL,str,n,NULL); SelectObject(vd,of);
    gpu_sync(s); for(y=0;y<s->h;y++)for(i=0;i<s->w;i++)if(((WORD*)(s->pixels+y*s->pitch))[i]!=vb[y*s->w+i])d++; lv_n++; if(d)lv_bad++; lv_px+=d; }
  if(((lv_n+lv_slow)&255)==1){ char b[80]; int k=0,j; DWORD v[4]={lv_n,lv_bad,lv_px,lv_slow},nw; b[k++]='L'; b[k++]='V'; for(j=0;j<4;j++){ char q[12]; int m=0; DWORD u=v[j]; b[k++]=' '; do{ q[m++]=(char)('0'+u%10); u/=10; }while(u); while(m)b[k++]=q[--m]; } b[k++]=10; WriteFile(GetStdHandle((DWORD)-11),b,k,&nw,0); }
  return r; }
#define txt_draw txt_draw_v
#endif
static BOOL WINAPI hk_ExtTextOutA(HDC dc,int x,int y,UINT opt,const void*rc,const char*s,UINT n,const int*dx){
  if(g_lazy&&dc==g_lazy->cdc){ if(!opt&&!dx&&s&&txt_draw(g_lazy,dc,x,y,s,n))return 1; lazy_sync(); }
  return p_ExtTextOutA(dc,x,y,opt,rc,s,n,dx); }
static BOOL WINAPI hk_TextOutA(HDC dc,int x,int y,const char*s,int n){
  if(g_lazy&&dc==g_lazy->cdc){ if(s&&n>=0&&txt_draw(g_lazy,dc,x,y,s,(DWORD)n))return 1; lazy_sync(); }
  return p_TextOutA(dc,x,y,s,n); }
static HANDLE WINAPI hk_SelectObject(HDC dc,HANDLE o){ if(g_lazy&&dc==g_lazy->cdc){ DWORD k=p_GetObjectType(o); if(k!=1&&k!=2&&k!=6)lazy_sync(); } return SelectObject(dc,o); } /* 筆、刷、字型以外（剪裁區、點陣圖）照舊 */
static int ieq(const char*a,const char*b){ for(;;a++,b++){ char x=*a,y=*b; if(x>='A'&&x<='Z')x+=32; if(x!=y)return 0; if(!x)return 1; } }
static int in_list(const char*n,const char*const*l){ for(;*l;l++)if(ieq(n,*l))return 1; return 0; }
/* 自己找繪圖函式的程式攔不完整：之後都不用 */
static void* WINAPI hk_GetProcAddress(void*m,const char*n){ if(m&&(m==GetModuleHandleA("gdi32.dll")||m==GetModuleHandleA("msvfw32.dll")||m==GetModuleHandleA("msimg32.dll")||(m==GetModuleHandleA("user32.dll")&&((DWORD)n<0x10000||*n=='D'||*n=='F'||*n=='T'||*n=='I')))){ lazy_sync(); g_hook=-1; } return p_GetProcAddress(m,n); }
static void lazy_install(void){
  /* 名稱一律小寫 */
  static const char*const skip[]={"kernel32.dll","winmm.dll","dsound.dll","dinput.dll","dinput8.dll","lz32.dll","advapi32.dll","ddraw.dll","dsetup.dll","ws2_32.dll","wsock32.dll","version.dll",NULL};
  static const char*const pass[]={"settextcolor","setbkmode","setbkcolor","gettextextentpoint32a","gettextextentpoint32w","gettextextentpointa","gettextmetricsa","gettextcolor","getbkmode","getdevicecaps","createfonta","createfontindirecta","createsolidbrush","createpen","getstockobject","deleteobject","createcompatibledc",
    "wsprintfa","wvsprintfa","setrect","copyrect","offsetrect","intersectrect","getsystemmetrics","getasynckeystate",NULL};
  BYTE*b=GetModuleHandleA(NULL),*code; void*k=GetModuleHandleA("kernel32.dll"),*g=GetModuleHandleA("gdi32.dll"); DWORD pe,rva,used=0,old; DWORD*imp; int text=0,pas;
  g_hook=-1; if(!b||!k||!g||*(WORD*)b!=0x5A4D)return;
  pe=*(DWORD*)(b+0x3C); if(*(DWORD*)(b+pe)!=0x4550)return; g_exe=(DWORD)b; g_exe_end=g_exe+*(DWORD*)(b+pe+80); rva=*(DWORD*)(b+pe+128); if(!rva)return;
  p_GetProcAddress=GetProcAddress;
#define NEED(m,n) if(!(*(void**)&p_##n=GetProcAddress(m,#n)))return;
  NEED(k,VirtualProtect) NEED(k,VirtualAlloc) NEED(g,GetCurrentObject) NEED(g,GetObjectA) NEED(g,GetObjectType) NEED(g,GetBkMode) NEED(g,SetBkMode) NEED(g,GetTextColor) NEED(g,SetTextColor) NEED(g,ExtTextOutA) NEED(g,TextOutA) NEED(g,GetTextExtentPoint32A)
#undef NEED
  code=p_VirtualAlloc(NULL,65536,0x3000,0x40); if(!code)return;
  for(pas=0;pas<2;pas++){ /* 先整份檢查一遍，沒有問題才改 */
    if(pas&&!text)return;
    for(imp=(DWORD*)(b+rva);imp[3];imp+=5){ const char*dll=(const char*)(b+imp[3]); DWORD*nm=(DWORD*)(b+(imp[0]?imp[0]:imp[4])),*fn=(DWORD*)(b+imp[4]); int sk=in_list(dll,skip),kn=ieq(dll,"kernel32.dll"),i;
      if(!imp[0])return; if(sk&&!kn)continue;
      for(i=0;nm[i];i++){ const char*n=(nm[i]&0x80000000u)?NULL:(const char*)(b+nm[i]+2); DWORD to=0;
        if(kn){ if(n&&ieq(n,"getprocaddress"))to=(DWORD)hk_GetProcAddress; else continue; }
        else if(n&&in_list(n,pass))continue;
        else if(n&&ieq(n,"exttextouta")){ to=(DWORD)hk_ExtTextOutA; text=1; }
        else if(n&&ieq(n,"textouta")){ to=(DWORD)hk_TextOutA; text=1; }
        else if(n&&ieq(n,"selectobject"))to=(DWORD)hk_SelectObject;
        if(!pas)continue;
        if(!to){ BYTE*c=code+used; if(used+32>65536)return; used+=32; to=(DWORD)c; /* cmp [g_lazy],0; je; pushad; pushfd; call lazy_sync; popfd; popad; jmp 原函式 */
          c[0]=0x83; c[1]=0x3D; *(DWORD*)(c+2)=(DWORD)&g_lazy; c[6]=0; c[7]=0x74; c[8]=9; c[9]=0x60; c[10]=0x9C; c[11]=0xE8; *(DWORD*)(c+12)=(DWORD)lazy_sync-(DWORD)(c+16); c[16]=0x9D; c[17]=0x61; c[18]=0xE9; *(DWORD*)(c+19)=fn[i]-(DWORD)(c+23); }
        if(!p_VirtualProtect(&fn[i],4,4,&old))return;
        fn[i]=to; p_VirtualProtect(&fn[i],4,old,&old); } } }
  g_hook=1; }
/* 回 1＝這次 GetDC 不必同步 */
static int lazy_begin(Surface*s,DWORD ret){
  if(!gpu_on()||g_hook<0||s->bpp!=16||s->dc||!s->cdc)return 0;
  if(!g_hook){ lazy_install(); if(g_hook<0)return 0; }
  if(ret<g_exe||ret>=g_exe_end)return 0;
  ring_flush(); /* 先送出排隊中的繪圖，下面問到的「顯示卡那份是否較新」才正確 */
  g_gp[0]=(DWORD)s->pixels; g_gp[1]=s->pitch*s->h; g_gp[2]=LAZY_QUERY; g_gp[3]=0; if(HOST_CALL(FLUSH_MAGIC,g_gp)!=2)return 0; /* 客體那份本來就是新的：照舊 */
  lazy_sync(); g_lazy=s; return 1; }
