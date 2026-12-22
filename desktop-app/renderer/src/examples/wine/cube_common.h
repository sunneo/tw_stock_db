/* 旋轉材質立方體四支範例（cube_d3d7／d3d8／d3d9／gl）的共用部分。
 * 不依賴 DirectX／OpenGL 標頭與匯入庫：介面一律 LoadLibrary，COM 虛擬表格號寫死。
 * 畫面左上角顯示每秒張數與「圖形介面自己回報的」裝置種類（不代表真的跑在顯示卡上）。
 * 持續旋轉到按 ESC 或關窗。建置：python build_cubes.py */
#include <windows.h>

#define W 640
#define H 480
typedef void *Obj;
#define VT(o) (*(void ***)(o))
#define CALL(o, slot, type) ((type)VT(o)[slot])

void *memset(void *d, int v, unsigned n) { unsigned char *a = d; while (n--) *a++ = (unsigned char)v; return d; }
void *memcpy(void *d, const void *s, unsigned n) { unsigned char *a = d; const unsigned char *b = s; while (n--) *a++ = *b++; return d; }
void __main(void) {}

static void say(const char *s) { DWORD w; int n = 0; while (s[n]) n++; WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), s, n, &w, 0); }
static void die(const char *what) { say("cube: FAIL "); say(what); say("\n"); ExitProcess(1); }

static float fsin(float x) { float t, r; int k; while (x > 3.14159265f) x -= 6.2831853f; while (x < -3.14159265f) x += 6.2831853f;
  t = x; r = x; for (k = 1; k < 7; k++) { r *= -x * x / (float)((2 * k) * (2 * k + 1)); t += r; } return t; }
static float fcos(float x) { return fsin(x + 1.5707963f); }

/* ---- 視窗 ---- */
static int g_quit;
static LRESULT CALLBACK wndproc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_DESTROY || m == WM_CLOSE || (m == WM_KEYDOWN && w == VK_ESCAPE)) { g_quit = 1; return 0; }
  return DefWindowProcA(h, m, w, l); }
static HWND make_window(const char *title, DWORD style) {
  static WNDCLASSA wc; RECT r = {0, 0, W, H}; HWND h;
  wc.lpfnWndProc = wndproc; wc.hInstance = GetModuleHandleA(0); wc.lpszClassName = "cube"; wc.style = CS_OWNDC;
  RegisterClassA(&wc);
  if (style != WS_POPUP) AdjustWindowRect(&r, style, FALSE);
  h = CreateWindowExA(0, "cube", title, style | WS_VISIBLE, 0, 0, r.right - r.left, r.bottom - r.top, 0, 0, wc.hInstance, 0);
  if (!h) die("window");
  ShowWindow(h, SW_SHOW); UpdateWindow(h); return h; }
static int pump(void) { MSG m; while (PeekMessageA(&m, 0, 0, 0, PM_REMOVE)) { if (m.message == WM_QUIT) g_quit = 1; TranslateMessage(&m); DispatchMessageA(&m); } return !g_quit; }

/* ---- 立方體：36 個頂點（位置、顏色、貼圖座標） ---- */
typedef struct { float x, y, z; DWORD color; float u, v; } Vtx;       /* XYZ|DIFFUSE|TEX1 = 0x142 */
typedef struct { float x, y, z, rhw; DWORD color; float u, v; } Tlv;  /* XYZRHW|DIFFUSE|TEX1 = 0x144 */
#define FVF_VTX 0x142
#define FVF_TLV 0x144
static Vtx g_cube[36];
static void build_cube(void) {
  /* 每面：原點、u 方向、v 方向（邊長 2）與面色調 */
  static const signed char f[6][9] = {
    {-1, 1,-1,  2,0,0,  0,-2,0}, { 1, 1, 1, -2,0,0,  0,-2,0}, {-1, 1, 1,  0,0,-2,  0,-2,0},
    { 1, 1,-1,  0,0,2,  0,-2,0}, {-1, 1, 1,  2,0,0,  0,0,-2}, {-1,-1,-1,  2,0,0,  0,0,2}};
  static const DWORD tint[6] = {0xffffffff, 0xffffc0c0, 0xffc0ffc0, 0xffc0c0ff, 0xffffffc0, 0xffc0ffff};
  static const signed char q[6][2] = {{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};
  int i, j;
  for (i = 0; i < 6; i++) for (j = 0; j < 6; j++) { Vtx *t = &g_cube[i * 6 + j]; int u = q[j][0], v = q[j][1];
    t->x = (float)(f[i][0] + f[i][3] * u + f[i][6] * v); t->y = (float)(f[i][1] + f[i][4] * u + f[i][7] * v);
    t->z = (float)(f[i][2] + f[i][5] * u + f[i][8] * v); t->color = tint[i]; t->u = (float)u; t->v = (float)v; } }

/* 64x64 材質（0x00RRGGBB）：棋盤、外框、對角線，旋轉方向看得出來 */
static DWORD texel(int x, int y) {
  if (x < 3 || y < 3 || x > 60 || y > 60) return 0xffd020;
  if (x - y < 3 && y - x < 3) return 0xe02020;
  if (((x >> 3) + (y >> 3)) & 1) return (DWORD)(40 + x * 2) << 8 | 0xff;
  return 0xf0f0f0; }

/* ---- 矩陣（列向量、列主序；直接給 OpenGL 當欄主序也成立） ---- */
static void m_identity(float *m) { int i; for (i = 0; i < 16; i++) m[i] = 0; m[0] = m[5] = m[10] = m[15] = 1; }
static void m_world(float *m, float a) { float b = a * 0.63f, ca = fcos(a), sa = fsin(a), cb = fcos(b), sb = fsin(b);
  m_identity(m); m[0] = ca; m[1] = sa * sb; m[2] = sa * cb; m[5] = cb; m[6] = -sb; m[8] = -sa; m[9] = ca * sb; m[10] = ca * cb; }
static void m_view(float *m) { m_identity(m); m[14] = 5.0f; }
static void m_proj(float *m) { int i; for (i = 0; i < 16; i++) m[i] = 0; m[0] = 1.8f * H / W; m[5] = 1.8f; m[10] = 100.0f / 99.0f; m[11] = 1; m[14] = -100.0f / 99.0f; }

/* ---- 畫面文字：3x5 點陣，每個亮點兩個三角形 ---- */
static const unsigned short glyph_az[26] = {025755,065656,034443,065556,074647,074644,034553,055755,072227,011152,055655,044447,057755,
  065555,025552,065644,025573,065655,034216,072222,055557,055552,055775,055255,055222,071247};
static const unsigned short glyph_09[10] = {075557,026227,071747,071717,055711,074717,074757,071111,075757,075717};
static Tlv g_hud[6000];
static int g_hudn;
static void hud_line(int px, int py, const char *s) {
  for (; *s; s++, px += 12) { int c = *s, g = 0, r, k, i;
    if (c >= 'a' && c <= 'z') c -= 32;
    if (c >= 'A' && c <= 'Z') g = glyph_az[c - 'A']; else if (c >= '0' && c <= '9') g = glyph_09[c - '0'];
    else if (c == '.') g = 000002; else if (c == ':') g = 002020; else if (c == '-') g = 000700;
    for (r = 0; r < 5; r++) for (k = 0; k < 3; k++) if (g >> (14 - r * 3 - k) & 1) {
      static const signed char q[6][2] = {{0,0},{1,0},{1,1},{0,0},{1,1},{0,1}};
      if (g_hudn + 6 > 6000) return;
      for (i = 0; i < 6; i++) { Tlv *t = &g_hud[g_hudn++]; t->x = (float)(px + (k + q[i][0]) * 3) - 0.5f; t->y = (float)(py + (r + q[i][1]) * 3) - 0.5f;
        t->z = 0; t->rhw = 1; t->color = 0xffffff00; t->u = t->v = 0; } } } }

/* ---- 每秒張數 ---- */
static DWORD g_t0, g_mark; static int g_frames, g_total; static char g_fps[32] = "FPS --";
static int put_num(char *d, unsigned v) { char t[12]; int n = 0, k = 0; do { t[n++] = (char)('0' + v % 10); v /= 10; } while (v); while (n) d[k++] = t[--n]; return k; }
static float angle(void) { if (!g_t0) g_t0 = g_mark = GetTickCount(); return (float)((GetTickCount() - g_t0) % 1000000u) * 0.001f; }
static void count_frame(const char *api) {
  DWORD now = GetTickCount(), el = now - g_mark; g_frames++; g_total++;
  if (el >= 1000) { unsigned f10 = (unsigned)g_frames * 10000u / el; int k = 4; char line[96]; int n = 0; const char *p;
    memcpy(g_fps, "FPS ", 4); k += put_num(g_fps + k, f10 / 10); g_fps[k++] = '.'; k += put_num(g_fps + k, f10 % 10); g_fps[k] = 0;
    for (p = api; *p; p++) line[n++] = *p; line[n++] = ' '; for (p = g_fps; *p; p++) line[n++] = *p;
    memcpy(line + n, " FRAMES ", 8); n += 8; n += put_num(line + n, (unsigned)g_total); line[n++] = '\n'; line[n] = 0; say(line);
    g_frames = 0; g_mark = now; } }
static void build_hud(const char *api, const char *dev) { g_hudn = 0; hud_line(8, 8, api); hud_line(8, 28, g_fps); hud_line(8, 48, dev); }
