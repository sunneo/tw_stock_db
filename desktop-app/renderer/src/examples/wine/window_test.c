/* 一般視窗小程式：主視窗有選單與文字框、會開第二個視窗與訊息方塊。用來看多視窗、彈出選單、滑鼠與鍵盤在頁面上正常。
 * 建置：python build_window_test.py。不需 C 執行期。 */
typedef unsigned long DWORD; typedef unsigned short WORD; typedef void* HANDLE; typedef void* HWND; typedef int BOOL; typedef long LONG;
#define WINAPI __stdcall
#define IMP __declspec(dllimport)
typedef struct { HWND hwnd; unsigned msg; DWORD wp; LONG lp; DWORD t; LONG x,y; } MSG;
typedef struct { unsigned style; LONG (WINAPI *proc)(HWND,unsigned,DWORD,LONG); int a,b; HANDLE inst,icon,cursor,brush; const char*menu,*name; } WC;
typedef struct { HANDLE dc; BOOL e; LONG l,t,r,b; BOOL x,y; char z[32]; } PS;
IMP void WINAPI ExitProcess(DWORD); IMP HANDLE WINAPI GetModuleHandleA(const char*);
IMP WORD WINAPI RegisterClassA(const WC*); IMP HWND WINAPI CreateWindowExA(DWORD,const char*,const char*,DWORD,int,int,int,int,HWND,HANDLE,HANDLE,void*);
IMP LONG WINAPI DefWindowProcA(HWND,unsigned,DWORD,LONG); IMP BOOL WINAPI GetMessageA(MSG*,HWND,unsigned,unsigned); IMP BOOL WINAPI TranslateMessage(const MSG*);
IMP LONG WINAPI DispatchMessageA(const MSG*); IMP void WINAPI PostQuitMessage(int); IMP int WINAPI MessageBoxA(HWND,const char*,const char*,unsigned);
IMP HANDLE WINAPI CreateMenu(void); IMP HANDLE WINAPI CreatePopupMenu(void); IMP BOOL WINAPI AppendMenuA(HANDLE,unsigned,DWORD,const char*);
IMP HANDLE WINAPI BeginPaint(HWND,PS*); IMP BOOL WINAPI EndPaint(HWND,const PS*); IMP BOOL WINAPI TextOutA(HANDLE,int,int,const char*,int); IMP HANDLE WINAPI GetStockObject(int);
IMP BOOL WINAPI InvalidateRect(HWND,const void*,BOOL); IMP HANDLE WINAPI LoadCursorA(HANDLE,const char*); IMP HWND WINAPI SetFocus(HWND); IMP BOOL WINAPI DestroyWindow(HWND);

static HWND top,edit,second; static HANDLE inst; static int clicks;
static LONG WINAPI proc(HWND w,unsigned m,DWORD wp,LONG lp){
  if(m==0x111&&w==top){ int id=wp&0xffff;   /* WM_COMMAND */
    if(id==1&&!second)second=CreateWindowExA(0,"WTEST","Second window",0x10CF0000,420,80,300,200,0,0,inst,0);
    if(id==2)MessageBoxA(w,"Message box text","Notice",0x40);
    if(id==3)DestroyWindow(w); return 0; }
  if(m==0x201&&w!=top){ clicks++; InvalidateRect(w,0,1); return 0; }   /* WM_LBUTTONDOWN */
  if(m==0x0F&&w!=top){ PS p; HANDLE dc=BeginPaint(w,&p); char s[]="Clicks: 0"; s[8]=(char)('0'+clicks%10); TextOutA(dc,20,20,s,9); EndPaint(w,&p); return 0; }
  if(m==0x02){ if(w==second)second=0; else if(w==top)PostQuitMessage(0); return 0; }
  return DefWindowProcA(w,m,wp,lp);
}
void start(void) __asm__("_start");
void start(void){ static WC c; MSG m; HANDLE bar=CreateMenu(),f=CreatePopupMenu(); inst=GetModuleHandleA(0);
  c.proc=proc; c.inst=inst; c.cursor=LoadCursorA(0,(const char*)32512); c.brush=GetStockObject(0); c.name="WTEST"; RegisterClassA(&c);
  AppendMenuA(f,0,1,"New window"); AppendMenuA(f,0,2,"Message box"); AppendMenuA(f,0x800,0,0); AppendMenuA(f,0,3,"Exit"); AppendMenuA(bar,0x10,(DWORD)f,"File");
  top=CreateWindowExA(0,"WTEST","Window test",0x10CF0000,20,20,380,280,0,bar,inst,0);
  edit=CreateWindowExA(0x200,"EDIT","",0x50001004,10,10,340,180,top,0,inst,0); SetFocus(edit);
  while(GetMessageA(&m,0,0,0)>0){ TranslateMessage(&m); DispatchMessageA(&m); }
  ExitProcess(0); }
