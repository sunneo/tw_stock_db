// 最小的 OpenGL 固定管線與 SDL2-GL 宣告（不需要 GL 標頭）。只包含 llvm_host.js 實作的函式與常數。
#ifndef FA_GL_MIN_H
#define FA_GL_MIN_H
#include <cstdint>

#define GL_TRIANGLES 0x0004
#define GL_QUADS 0x0007
#define GL_POINTS 0x0000
#define GL_COLOR_BUFFER_BIT 0x00004000
#define GL_DEPTH_BUFFER_BIT 0x00000100
#define GL_DEPTH_TEST 0x0B71
#define GL_PROJECTION 0x1701
#define GL_MODELVIEW 0x1700
#define SDL_WINDOW_OPENGL 0x2
#define SDL_GL_DOUBLEBUFFER 5
#define SDL_GL_DEPTH_SIZE 6

extern "C" {
void* SDL_GL_CreateContext(void* win);
void SDL_GL_DeleteContext(void* ctx);
int SDL_GL_SetAttribute(int attr, int value);
int SDL_GL_SetSwapInterval(int interval);
void SDL_GL_SwapWindow(void* win);
void glBegin(uint32_t mode);
void glEnd(void);
void glClear(uint32_t mask);
void glClearColor(float r, float g, float b, float a);
void glColor3f(float r, float g, float b);
void glColor4f(float r, float g, float b, float a);
void glVertex2f(float x, float y);
void glVertex3f(float x, float y, float z);
void glEnable(uint32_t cap);
void glDisable(uint32_t cap);
void glMatrixMode(uint32_t mode);
void glLoadIdentity(void);
void glPushMatrix(void);
void glPopMatrix(void);
void glTranslatef(float x, float y, float z);
void glRotatef(float angle, float x, float y, float z);
void glScalef(float x, float y, float z);
void glViewport(int x, int y, int w, int h);
void glOrtho(double l, double r, double b, double t, double n, double f);
void glFrustum(double l, double r, double b, double t, double n, double f);
void gluPerspective(double fovy, double aspect, double zn, double zf);
}
#endif
