/* 旋轉材質立方體：OpenGL 1.1（只用固定管線與立即模式）。 */
#include "cube_common.h"
#define GLF(name, ...) static void (WINAPI *name)(__VA_ARGS__)
GLF(glClearColor_, float, float, float, float); GLF(glClear_, unsigned); GLF(glEnable_, unsigned); GLF(glDisable_, unsigned);
GLF(glViewport_, int, int, int, int); GLF(glMatrixMode_, unsigned); GLF(glLoadMatrixf_, const float *); GLF(glMultMatrixf_, const float *);
GLF(glLoadIdentity_, void); GLF(glOrtho_, double, double, double, double, double, double);
GLF(glFrustum_, double, double, double, double, double, double);
GLF(glBegin_, unsigned); GLF(glEnd_, void); GLF(glVertex3f_, float, float, float); GLF(glTexCoord2f_, float, float);
GLF(glColor3ub_, unsigned char, unsigned char, unsigned char);
GLF(glBindTexture_, unsigned, unsigned); GLF(glGenTextures_, int, unsigned *); GLF(glTexParameteri_, unsigned, unsigned, int);
GLF(glTexImage2D_, unsigned, int, int, int, int, int, unsigned, unsigned, const void *);
static const unsigned char *(WINAPI *glGetString_)(unsigned);

static HMODULE gl;
static void *sym(const char *n) { void *p = (void *)GetProcAddress(gl, n); if (!p) die(n); return p; }
#define LOAD(x) x##_ = sym(#x)
static unsigned char pix[64 * 64 * 4];
static char dev_text[64];

static void vtx(const Vtx *t) {
  glColor3ub_((unsigned char)(t->color >> 16), (unsigned char)(t->color >> 8), (unsigned char)t->color);
  glTexCoord2f_(t->u, t->v);
  glVertex3f_(t->x, t->y, -t->z); }   /* 立方體資料是左手座標，OpenGL 是右手 */

void start(void) {
  HWND hwnd; HDC dc; PIXELFORMATDESCRIPTOR pfd; HGLRC rc; unsigned tex = 0; int i, x, y; float m[16];
  void *(WINAPI *create)(HDC); BOOL (WINAPI *current)(HDC, void *);
  hwnd = make_window("OPENGL CUBE", WS_OVERLAPPEDWINDOW);
  gl = LoadLibraryA("opengl32.dll"); if (!gl) die("load opengl32.dll");
  create = sym("wglCreateContext"); current = sym("wglMakeCurrent");
  dc = GetDC(hwnd);
  memset(&pfd, 0, sizeof(pfd)); pfd.nSize = sizeof(pfd); pfd.nVersion = 1;
  pfd.dwFlags = PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER; pfd.cColorBits = 32; pfd.cDepthBits = 16;
  i = ChoosePixelFormat(dc, &pfd); if (!i || !SetPixelFormat(dc, i, &pfd)) die("SetPixelFormat");
  rc = create(dc); if (!rc || !current(dc, rc)) die("wglCreateContext");
  LOAD(glClearColor); LOAD(glClear); LOAD(glEnable); LOAD(glDisable); LOAD(glViewport); LOAD(glMatrixMode); LOAD(glLoadMatrixf);
  LOAD(glMultMatrixf); LOAD(glLoadIdentity); LOAD(glOrtho); LOAD(glFrustum); LOAD(glBegin); LOAD(glEnd); LOAD(glVertex3f);
  LOAD(glTexCoord2f); LOAD(glColor3ub); LOAD(glBindTexture); LOAD(glGenTextures); LOAD(glTexParameteri); LOAD(glTexImage2D); LOAD(glGetString);
  { const unsigned char *r = glGetString_(0x1F01); int n = 0; memcpy(dev_text, "DEVICE ", 7); n = 7;
    while (r && *r && n < 40) dev_text[n++] = (char)*r++; dev_text[n] = 0; say(dev_text); say("\n"); }
  for (y = 0; y < 64; y++) for (x = 0; x < 64; x++) { DWORD c = texel(x, y); unsigned char *p = pix + (y * 64 + x) * 4;
    p[0] = (unsigned char)(c >> 16); p[1] = (unsigned char)(c >> 8); p[2] = (unsigned char)c; p[3] = 255; }
  glGenTextures_(1, &tex); glBindTexture_(0x0DE1, tex);
  glTexParameteri_(0x0DE1, 0x2801, 0x2600); glTexParameteri_(0x0DE1, 0x2800, 0x2600);
  glTexImage2D_(0x0DE1, 0, 0x1908, 64, 64, 0, 0x1908, 0x1401, pix);
  build_cube(); glViewport_(0, 0, W, H); glClearColor_(0.063f, 0.094f, 0.188f, 1);
  say("OPENGL cube: running\n");
  while (pump()) {
    float w[16];
    glClear_(0x4000 | 0x100);
    glEnable_(0x0B71); glEnable_(0x0DE1); glBindTexture_(0x0DE1, tex);
    glMatrixMode_(0x1701); glLoadIdentity_();
    glFrustum_(-1.0 / 1.8 * W / H, 1.0 / 1.8 * W / H, -1.0 / 1.8, 1.0 / 1.8, 1.0, 100.0);
    /* 與 Direct3D 同一組旋轉：z 反號（左手轉右手） */
    m_world(w, angle()); w[2] = -w[2]; w[6] = -w[6]; w[8] = -w[8]; w[9] = -w[9];
    glMatrixMode_(0x1700); m_view(m); m[14] = -5.0f; glLoadMatrixf_(m); glMultMatrixf_(w);
    glBegin_(4); for (i = 0; i < 36; i++) vtx(&g_cube[i]); glEnd_();
    build_hud("OPENGL", dev_text);
    glDisable_(0x0B71); glDisable_(0x0DE1);
    glMatrixMode_(0x1701); glLoadIdentity_(); glOrtho_(0, W, H, 0, -1, 1);
    glMatrixMode_(0x1700); glLoadIdentity_();
    glBegin_(4); glColor3ub_(255, 255, 0); for (i = 0; i < g_hudn; i++) glVertex3f_(g_hud[i].x + 0.5f, g_hud[i].y + 0.5f, 0); glEnd_();
    SwapBuffers(dc);
    count_frame("OPENGL");
  }
  ExitProcess(0);
}
