/* DirectSetup shim: DirectX components are already provided by the other
   host shims, so there is nothing to install. DirectXSetup reports success
   (no restart), GetVersion reports the emulated 4.9.0.904 (DX 9.0c level),
   and application registration is kept in memory for IsAppInstalled.
   No files are copied and no registry is written. */
typedef unsigned long DWORD; typedef unsigned short WORD;
#define DSETUPERR_SUCCESS 0
#define DSETUPERR_SUCCESS_RESTART 1
#define DSETUPERR_SOURCEFILENOTFOUND (-2)
#define DX_VERSION 0x00040009UL  /* HIWORD=4 LOWORD=9 */
#define DX_REVISION 0x00000388UL /* HIWORD=0 LOWORD=904 */
int __stdcall DllMain(void *h, DWORD reason, void *r){(void)h;(void)reason;(void)r;return 1;}
static void *g_callback;
static DWORD g_apps[16][4]; static int g_napps;
static int guid_eq(const DWORD *a,const DWORD *b){return a[0]==b[0]&&a[1]==b[1]&&a[2]==b[2]&&a[3]==b[3];}
int __stdcall DirectXSetupA(void *hwnd, const char *root, DWORD flags){
  (void)hwnd;(void)root;(void)flags; return DSETUPERR_SUCCESS; }
int __stdcall DirectXSetupW(void *hwnd, const WORD *root, DWORD flags){
  (void)hwnd;(void)root;(void)flags; return DSETUPERR_SUCCESS; }
int __stdcall DirectXSetupGetVersion(DWORD *ver, DWORD *rev){
  if(!ver && !rev) return 0;
  if(ver) *ver=DX_VERSION; if(rev) *rev=DX_REVISION; return 1; }
static int lower(int c){ return (c>='A'&&c<='Z')?c+32:c; }
static int name_is_dx(const char *s){
  static const char *names[]={"ddraw.dll","dsound.dll","d3d8.dll","d3d9.dll",
    "dinput8.dll","dinput.dll","dmusic.dll","quartz.dll","dpnet.dll","dplayx.dll",
    "dxgi.dll","d3d10.dll","xinput1_3.dll","dsetup.dll","dsetup32.dll",0};
  const char *base=s; int i,j;
  if(!s) return 0;
  for(i=0;s[i];i++) if(s[i]=='\\'||s[i]=='/') base=s+i+1;
  for(j=0;names[j];j++){ const char *n=names[j];
    for(i=0;;i++){ if(lower(base[i])!=n[i]) break; if(!n[i]) return 1; } }
  return 0; }
int __stdcall DirectXSetupGetFileVersion(const char *file, DWORD *ver, DWORD *rev){
  if(ver) *ver=0; if(rev) *rev=0;
  if(!name_is_dx(file)) return 0;
  if(ver) *ver=DX_VERSION; if(rev) *rev=DX_REVISION; return 1; }
int __stdcall DirectXSetupIsAppInstalled(const DWORD *guid){
  int i; if(!guid) return 0;
  for(i=0;i<g_napps;i++) if(guid_eq(g_apps[i],guid)) return 1;
  return 0; }
/* DIRECTXREGISTERAPP: dwSize,dwFlags,lpszApplicationName,guidApplication,... */
static const DWORD *reg_guid(const void *p){
  const DWORD *d=(const DWORD*)p;
  if(!p || d[0]<28) return 0; return d+3; }
int __stdcall DirectXRegisterApplicationA(void *hwnd, const void *app){
  const DWORD *g=reg_guid(app); int i; (void)hwnd;
  if(!g) return DSETUPERR_SOURCEFILENOTFOUND;
  for(i=0;i<g_napps;i++) if(guid_eq(g_apps[i],g)) return DSETUPERR_SUCCESS;
  if(g_napps<16){ for(i=0;i<4;i++) g_apps[g_napps][i]=g[i]; g_napps++; }
  return DSETUPERR_SUCCESS; }
int __stdcall DirectXRegisterApplicationW(void *hwnd, const void *app){
  return DirectXRegisterApplicationA(hwnd,app); }
int __stdcall DirectXUnRegisterApplicationA(void *hwnd, const void *app){
  const DWORD *g=reg_guid(app); int i,j; (void)hwnd;
  if(!g) return DSETUPERR_SOURCEFILENOTFOUND;
  for(i=0;i<g_napps;i++) if(guid_eq(g_apps[i],g)){
    for(j=i+1;j<g_napps;j++){ int k; for(k=0;k<4;k++) g_apps[j-1][k]=g_apps[j][k]; }
    g_napps--; break; }
  return DSETUPERR_SUCCESS; }
int __stdcall DirectXUnRegisterApplicationW(void *hwnd, const void *app){
  return DirectXUnRegisterApplicationA(hwnd,app); }
int __stdcall DirectXSetupSetCallback(void *cb){ g_callback=cb; (void)g_callback; return 1; }
