// 最小的 OpenGL 固定管線與 SDL2-GL 宣告（不需要 GL 標頭）。只包含 llvm_host.js 實作的函式與常數。
#ifndef FA_GL_MIN_H
#define FA_GL_MIN_H
#include <cstddef>
#include <cstdint>

#define GL_LINES 0x0001
#define GL_TRIANGLES 0x0004
#define GL_QUADS 0x0007
#define GL_POINTS 0x0000
#define GL_COLOR_BUFFER_BIT 0x00004000
#define GL_DEPTH_BUFFER_BIT 0x00000100
#define GL_DEPTH_TEST 0x0B71
#define GL_PROJECTION 0x1701
#define GL_MODELVIEW 0x1700
#define GL_BLEND 0x0BE2
#define GL_SRC_ALPHA 0x0302
#define GL_ONE 1
#define GL_POINT_SMOOTH 0x0B10
#define GL_POINT_DISTANCE_ATTENUATION 0x8129
#define GL_ARRAY_BUFFER 0x8892
#define GL_DYNAMIC_DRAW 0x88E8
#define GL_VERTEX_ARRAY 0x8074
#define GL_FLOAT 0x1406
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
void gluLookAt(double ex, double ey, double ez, double cx, double cy, double cz, double ux, double uy, double uz);
void glPointSize(float size);
void glLineWidth(float w);
void glBlendFunc(uint32_t sf, uint32_t df);
void glPointParameterfv(uint32_t pname, const float* p);
void glColor4f(float r, float g, float b, float a);
void glGenBuffers(int32_t n, uint32_t* ids);
void glBindBuffer(uint32_t target, uint32_t id);
void glBufferData(uint32_t target, size_t size, const void* data, uint32_t usage);
void glEnableClientState(uint32_t cap);
void glDisableClientState(uint32_t cap);
void glVertexPointer(int32_t size, uint32_t type, int32_t stride, const void* ptr);
void glDrawArrays(uint32_t mode, int32_t first, int32_t count);
}
#endif
