/* OpenGL 直接顯示的驗收程式（python build_present_test.py）：
 *   present_test.exe        純動畫；每 16 格 glReadPixels 核對畫面中央與四角
 *   present_test.exe gdi    同上，另外每格換頁後用 GDI 疊字
 * 結果印到標準輸出：READ ok=.. bad=..；底色每格變，中央是固定綠色方塊，上半左邊紅、右邊藍（確認沒有上下顛倒）。 */
#include <windows.h>
typedef unsigned int U;
void WINAPI glClearColor(float,float,float,float); void WINAPI glClear(U); void WINAPI glBegin(U); void WINAPI glEnd(void);
void WINAPI glColor3f(float,float,float); void WINAPI glVertex2f(float,float); void WINAPI glReadPixels(int,int,int,int,U,U,void*); void WINAPI glFinish(void);
BOOL WINAPI wglSwapBuffers(HDC); /* 其餘 wgl 函式 windows.h 已宣告 */
static LRESULT CALLBACK proc(HWND h,UINT m,WPARAM w,LPARAM l){
  if(m==WM_DESTROY){ PostQuitMessage(0); return 0; }
  if(m==WM_ERASEBKGND)return 1;
  return DefWindowProcA(h,m,w,l); }
static void out(const char*s){ DWORD n=0; int k=0; while(s[k])k++; WriteFile(GetStdHandle(STD_OUTPUT_HANDLE),s,k,&n,0); }
static void quad(float x0,float y0,float x1,float y1){ glBegin(7); glVertex2f(x0,y0); glVertex2f(x1,y0); glVertex2f(x1,y1); glVertex2f(x0,y1); glEnd(); }
static int near_(int a,int b){ return a-b<3&&b-a<3; }
static BYTE px[4];
static int is(int x,int y,int r,int g,int b){ glReadPixels(x,y,1,1,0x1908,0x1401,px); return near_(px[0],r)&&near_(px[1],g)&&near_(px[2],b); }
void __stdcall start(void){
  static WNDCLASSA wc; MSG m; HWND h; HDC dc; char b[128]; int i,ok=0,bad=0,gdi=0; const char*c=GetCommandLineA(); RECT r; DWORD t0;
  for(i=0;c[i];i++)if(c[i]==' '&&c[i+1]=='g'&&c[i+2]=='d'&&c[i+3]=='i')gdi=1;
  wc.lpfnWndProc=proc; wc.hInstance=GetModuleHandleA(0); wc.lpszClassName="PRT"; wc.style=CS_OWNDC; RegisterClassA(&wc);
  h=CreateWindowExA(0,"PRT","present_test",WS_OVERLAPPEDWINDOW|WS_VISIBLE,40,30,420,360,0,0,wc.hInstance,0);
  dc=GetDC(h); wglMakeCurrent(dc,wglCreateContext(dc)); GetClientRect(h,&r); t0=GetTickCount();
  for(i=0;;i++){ int g=(i*8)&255, hh=r.bottom, w=r.right;
    while(PeekMessageA(&m,0,0,0,PM_REMOVE)){ if(m.message==WM_QUIT)ExitProcess(0); DispatchMessageA(&m); }
    glClearColor(g/255.0f,g/255.0f,0.5f,1); glClear(0x4000);
    glColor3f(1,0,0); quad(-1,0.5f,-0.5f,1); glColor3f(0,0,1); quad(0.5f,0.5f,1,1); glColor3f(0,1,0); quad(-0.2f,-0.2f,0.2f,0.2f);
    if(i%16==7){ /* OpenGL 的 y 由下往上 */
      if(is(w/2,hh/2,0,255,0)&&is(4,hh-5,255,0,0)&&is(w-5,hh-5,0,0,255)&&is(4,4,g,g,128))ok++; else bad++; }
    wglSwapBuffers(dc);
    if(i%16==11){ if(is(w/2,hh/2,0,255,0)&&is(4,hh-5,255,0,0))ok++; else bad++; } /* 換頁之後再讀 */
    if(gdi){ SetBkColor(dc,0x00FFFF); SetTextColor(dc,0); wsprintfA(b," GDI %d ",i); TextOutA(dc,10,hh-40,b,lstrlenA(b)); }
    if(i%64==63){ wsprintfA(b,"READ ok=%d bad=%d frames=%d ms=%d\r\n",ok,bad,i+1,(int)(GetTickCount()-t0)); out(b); } } }
