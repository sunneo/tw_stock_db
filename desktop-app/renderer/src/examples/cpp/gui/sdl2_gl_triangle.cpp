// SDL2＋OpenGL 固定管線三角形（C++ 版，對應 llc/gui/sdl2_gl_triangle.ll）。
// 滑鼠左鍵拖曳旋轉、滾輪縮放；Esc 離開。命令列第一個參數＝跑幾幀後離開（測試用）。
#include <cstdio>
#include <cstdlib>
#include "../common/sdl2_min.h"
#include "../common/gl_min.h"

static const int W = 640, H = 480;

static void drawTriangle() {
    glBegin(GL_TRIANGLES);
    glColor3f(1.0f, 0.2f, 0.2f); glVertex3f(-1.0f, -0.8f, 0.0f);
    glColor3f(0.2f, 1.0f, 0.2f); glVertex3f( 1.0f, -0.8f, 0.0f);
    glColor3f(0.2f, 0.4f, 1.0f); glVertex3f( 0.0f,  1.0f, 0.0f);
    glEnd();
}

int main(int argc, char** argv) {
    long limit = argc >= 2 ? std::strtol(argv[1], nullptr, 10) : 0;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);
    SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 24);
    void* win = SDL_CreateWindow("C++ GL triangle", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, W, H, SDL_WINDOW_SHOWN | SDL_WINDOW_OPENGL);
    void* ctx = SDL_GL_CreateContext(win);
    SDL_GL_SetSwapInterval(1);
    glEnable(GL_DEPTH_TEST);

    float angleY = 0.0f, angleX = 0.0f, zoom = 1.0f;
    bool dragging = false;
    long frames = 0;
    bool running = true;
    while (running) {
        SDL_Event e;
        while (SDL_PollEvent(&e)) {
            if (e.type == SDL_QUIT) { running = false; break; }
            if (e.type == SDL_KEYDOWN && sdl_event_scancode(&e) == SDL_SCANCODE_ESCAPE) { running = false; break; }
            if (e.type == SDL_MOUSEBUTTONDOWN || e.type == SDL_MOUSEBUTTONUP) {
                if (e.bytes[16] == 1) dragging = (e.type == SDL_MOUSEBUTTONDOWN);   // 左鍵：button 在 +16
            } else if (e.type == SDL_MOUSEMOTION && dragging) {
                angleY += (float)sdl_event_i32(&e, 28) * 0.5f;                       // xrel 在 +28
                angleX += (float)sdl_event_i32(&e, 32) * 0.5f;                       // yrel 在 +32
            } else if (e.type == SDL_MOUSEWHEEL) {
                zoom *= (sdl_event_i32(&e, 20) > 0) ? 1.1f : 0.9f;                   // y 在 +20
            }
        }
        if (!running) break;

        glViewport(0, 0, W, H);
        glClearColor(0.05f, 0.05f, 0.1f, 1.0f);
        glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        glMatrixMode(GL_PROJECTION);
        glLoadIdentity();
        gluPerspective(45.0, (double)W / (double)H, 0.1, 100.0);
        glMatrixMode(GL_MODELVIEW);
        glLoadIdentity();
        glTranslatef(0.0f, 0.0f, -4.0f);
        glScalef(zoom, zoom, zoom);
        glRotatef(angleX, 1.0f, 0.0f, 0.0f);
        glRotatef(angleY, 0.0f, 1.0f, 0.0f);
        drawTriangle();
        SDL_GL_SwapWindow(win);

        frames++;
        if (limit > 0 && frames >= limit) break;
        SDL_Delay(16);
    }
    std::printf("gl frames=%ld\n", frames);
    SDL_GL_DeleteContext(ctx);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
