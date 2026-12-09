// 3D SPH 流體（C++ 版，對應 llc/gpgpu/fluid3d.ll；參考 examples/python/gpgpu/fluid3d.py）。
// 1000 顆（side=10）水粒子，每一步對所有其他粒子做兩次加總（密度；再算壓力與黏滯力），O(N²)。
// 實作在這裡；gpgpu/fluid3d.cpp 是 CPU 版，gpgpu/fluid3d_cl.cpp 把兩個加總換成 OpenCL 核心（float32，CPU／GPU 按鈕可切換）。
// 用法：fluid3d [frames=0（0＝不結束）] [side=10（6..14）]
// 操作：左鍵拖曳旋轉、滾輪縮放、空白＝晃一下水、P 暫停、R 重置、Esc 離開。
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "sdl2_min.h"
#include "gl_min.h"
#include "font7x13.h"
#ifdef FLUID_WITH_CL
#include "opencl_min.h"
#endif

// ---------------------------------------------------------------- 常數（與 Python 版相同）
static const float H_R = 0.1f;                          // 平滑半徑
static const float SPACING = H_R / 2.0f;                // 初始格點間距
static const float RHO0 = 1000.0f;                      // 靜止密度
static const float MASS = RHO0 * SPACING * SPACING * SPACING;
static const float K_GAS = 200.0f, MU = 3.0f, GRAVITY = -9.8f, DT = 0.003f;
static const float WALL_LO = 0.02f, WALL_HI = 0.98f, WALL_DAMP = 0.3f;
static const float PI_F = 3.14159265f;
static const float POLY6 = 315.0f / (64.0f * PI_F * H_R * H_R * H_R * H_R * H_R * H_R * H_R * H_R * H_R);
static const float SPIKY = -45.0f / (PI_F * H_R * H_R * H_R * H_R * H_R * H_R);
static const float VISC = 45.0f / (PI_F * H_R * H_R * H_R * H_R * H_R * H_R);
static const int MAXN = 14 * 14 * 14;

static uint32_t g_seed = 7;
static float urand(float lo, float hi) {
    g_seed = (g_seed * 1103515245u + 12345u) & 0x7fffffffu;
    return lo + (hi - lo) * ((float)(g_seed >> 8) / 8388608.0f);
}

// ---------------------------------------------------------------- 模擬狀態（float32）
struct Fluid {
    int side = 10, n = 1000, steps = 0;
    std::vector<float> px, py, pz, vx, vy, vz, rho, ax, ay, az;
    float lastMs = 0.0f;

    void init(int s) {
        side = s;
        n = s * s * s;
        px.assign(n, 0); py.assign(n, 0); pz.assign(n, 0);
        vx.assign(n, 0); vy.assign(n, 0); vz.assign(n, 0);
        rho.assign(n, RHO0); ax.assign(n, 0); ay.assign(n, 0); az.assign(n, 0);
        // 與 Python 的 meshgrid(ij) 一樣：x 最慢、z 最快
        for (int ix = 0; ix < s; ix++)
            for (int iy = 0; iy < s; iy++)
                for (int iz = 0; iz < s; iz++) {
                    int k = (ix * s + iy) * s + iz;
                    px[k] = ix * SPACING + 0.05f;
                    py[k] = iy * SPACING + 0.05f + 0.3f;
                    pz[k] = iz * SPACING + 0.05f;
                }
        steps = 0;
    }

    // CPU：密度，再算壓力與黏滯力（與 forces_cpu 相同）
    void forcesCpu() {
        const float h2 = H_R * H_R;
        for (int i = 0; i < n; i++) {
            float s = 0;
            for (int j = 0; j < n; j++) {
                float dx = px[i] - px[j], dy = py[i] - py[j], dz = pz[i] - pz[j];
                float r2 = dx * dx + dy * dy + dz * dz;
                if (r2 < h2) { float t = h2 - r2; s += t * t * t; }
            }
            rho[i] = MASS * POLY6 * s;
        }
        std::vector<float> p(n);
        for (int i = 0; i < n; i++) { float v = K_GAS * (rho[i] - RHO0); p[i] = v > 0 ? v : 0; }
        for (int i = 0; i < n; i++) {
            float fx = 0, fy = 0, fz = 0;
            for (int j = 0; j < n; j++) {
                float dx = px[i] - px[j], dy = py[i] - py[j], dz = pz[i] - pz[j];
                float r2 = dx * dx + dy * dy + dz * dz;
                if (r2 < h2 && r2 > 1e-12f) {
                    float r = std::sqrt(r2);
                    float t = H_R - r;
                    float c = -MASS * (p[i] + p[j]) / (2.0f * rho[j]) * (SPIKY * t * t) / r;
                    float lap = VISC * t * MASS / rho[j];
                    fx += c * dx + MU * lap * (vx[j] - vx[i]);
                    fy += c * dy + MU * lap * (vy[j] - vy[i]);
                    fz += c * dz + MU * lap * (vz[j] - vz[i]);
                }
            }
            ax[i] = fx / rho[i];
            ay[i] = fy / rho[i] + GRAVITY;
            az[i] = fz / rho[i];
        }
    }

    // 積分（半隱式尤拉）與反射牆
    void integrate() {
        for (int i = 0; i < n; i++) {
            vx[i] += ax[i] * DT; vy[i] += ay[i] * DT; vz[i] += az[i] * DT;
            px[i] += vx[i] * DT; py[i] += vy[i] * DT; pz[i] += vz[i] * DT;
        }
        for (int i = 0; i < n; i++) {
            wall(px[i], vx[i]); wall(py[i], vy[i]); wall(pz[i], vz[i]);
        }
        steps++;
    }
    static void wall(float& a, float& va) {
        if (a < WALL_LO) { a = WALL_LO; va *= -WALL_DAMP; }
        if (a > WALL_HI) { a = WALL_HI; va *= -WALL_DAMP; }
    }
    void shake() {   // 空白：所有粒子一起晃一下
        for (int i = 0; i < n; i++) { vx[i] += urand(-1.5f, 1.5f); vy[i] += urand(0.0f, 1.0f); vz[i] += urand(-1.5f, 1.5f); }
    }
};

#ifdef FLUID_WITH_CL
// 終端機提供的查詢：上一次核心實際跑在哪（2＝CPU；其他值＝GPU）
extern "C" int fa_cl_backend(void);
// ---------------------------------------------------------------- OpenCL：密度與力（float32，每個粒子一個工作項目）
static const char* kFluidSrc =
    "__kernel void density(__global const float* px, __global const float* py, __global const float* pz, __global float* rho,\n"
    "                      int n, float h2, float coef) {\n"
    "  int i = get_global_id(0);\n"
    "  if (i < n) {\n"
    "    float xi = px[i], yi = py[i], zi = pz[i];\n"
    "    float s = 0.0f;\n"
    "    for (int j = 0; j < n; j++) {\n"
    "      float dx = xi - px[j], dy = yi - py[j], dz = zi - pz[j];\n"
    "      float r2 = dx * dx + dy * dy + dz * dz;\n"
    "      if (r2 < h2) { float t = h2 - r2; s += t * t * t; }\n"
    "    }\n"
    "    rho[i] = coef * s;\n"
    "  }\n"
    "}\n"
    "__kernel void force(__global const float* px, __global const float* py, __global const float* pz,\n"
    "                    __global const float* vx, __global const float* vy, __global const float* vz,\n"
    "                    __global const float* rho, __global float* ax, __global float* ay, __global float* az,\n"
    "                    int n, float h, float mass, float spiky, float visc, float k, float rho0, float mu, float grav) {\n"
    "  int i = get_global_id(0);\n"
    "  if (i < n) {\n"
    "    float h2 = h * h;\n"
    "    float pi_ = k * (rho[i] - rho0);\n"
    "    if (pi_ < 0.0f) pi_ = 0.0f;\n"
    "    float xi = px[i], yi = py[i], zi = pz[i];\n"
    "    float vxi = vx[i], vyi = vy[i], vzi = vz[i];\n"
    "    float fx = 0.0f, fy = 0.0f, fz = 0.0f;\n"
    "    for (int j = 0; j < n; j++) {\n"
    "      float dx = xi - px[j], dy = yi - py[j], dz = zi - pz[j];\n"
    "      float r2 = dx * dx + dy * dy + dz * dz;\n"
    "      if (r2 < h2 && r2 > 1e-12f) {\n"
    "        float r = sqrt(r2);\n"
    "        float t = h - r;\n"
    "        float pj = k * (rho[j] - rho0);\n"
    "        if (pj < 0.0f) pj = 0.0f;\n"
    "        float c = -mass * (pi_ + pj) / (2.0f * rho[j]) * (spiky * t * t) / r;\n"
    "        float lap = visc * t * mass / rho[j];\n"
    "        fx += c * dx + mu * lap * (vx[j] - vxi);\n"
    "        fy += c * dy + mu * lap * (vy[j] - vyi);\n"
    "        fz += c * dz + mu * lap * (vz[j] - vzi);\n"
    "      }\n"
    "    }\n"
    "    ax[i] = fx / rho[i];\n"
    "    ay[i] = fy / rho[i] + grav;\n"
    "    az[i] = fz / rho[i];\n"
    "  }\n"
    "}\n";

struct ClFluid {
    bool ready = false;
    cl_context ctx = nullptr;
    cl_command_queue q = nullptr;
    cl_program prog = nullptr;
    cl_kernel kd = nullptr, kf = nullptr;
    cl_mem b[10] = {nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr};   // px py pz vx vy vz rho ax ay az
};
static ClFluid g_cl;

static bool clSetupFluid(char* why, size_t whyLen) {
    cl_int err = CL_SUCCESS;
    cl_platform_id plat = nullptr;
    cl_device_id dev = nullptr;
    if (clGetPlatformIDs(1, &plat, nullptr) != CL_SUCCESS || clGetDeviceIDs(plat, CL_DEVICE_TYPE_ALL, 1, &dev, nullptr) != CL_SUCCESS) {
        std::snprintf(why, whyLen, "no OpenCL device");
        return false;
    }
    g_cl.ctx = clCreateContext(nullptr, 1, &dev, nullptr, nullptr, &err);
    if (err != CL_SUCCESS) { std::snprintf(why, whyLen, "clCreateContext %d", (int)err); return false; }
    g_cl.q = clCreateCommandQueue(g_cl.ctx, dev, 0, &err);
    const char* srcs[1] = {kFluidSrc};
    g_cl.prog = clCreateProgramWithSource(g_cl.ctx, 1, srcs, nullptr, &err);
    if (err != CL_SUCCESS || clBuildProgram(g_cl.prog, 1, &dev, nullptr, nullptr, nullptr) != CL_SUCCESS) {
        std::snprintf(why, whyLen, "OpenCL build failed");
        return false;
    }
    g_cl.kd = clCreateKernel(g_cl.prog, "density", &err);
    g_cl.kf = clCreateKernel(g_cl.prog, "force", &err);
    if (err != CL_SUCCESS) { std::snprintf(why, whyLen, "clCreateKernel %d", (int)err); return false; }
    size_t bytes = sizeof(float) * (size_t)MAXN;
    for (int i = 0; i < 10; i++) {
        g_cl.b[i] = clCreateBuffer(g_cl.ctx, CL_MEM_READ_WRITE, bytes, nullptr, &err);
        if (err != CL_SUCCESS) { std::snprintf(why, whyLen, "clCreateBuffer %d", (int)err); return false; }
    }
    g_cl.ready = true;
    return true;
}

// GPU：密度 → 力；回傳 false 表示要退回 CPU
static bool forcesGpu(Fluid& f) {
    size_t bytes = sizeof(float) * (size_t)f.n;
    const float* src[6] = {f.px.data(), f.py.data(), f.pz.data(), f.vx.data(), f.vy.data(), f.vz.data()};
    for (int i = 0; i < 6; i++)
        if (clEnqueueWriteBuffer(g_cl.q, g_cl.b[i], 1, 0, bytes, src[i], 0, nullptr, nullptr) != CL_SUCCESS) return false;
    int n = f.n;
    float h = H_R, mass = MASS, spiky = SPIKY, visc = VISC, k = K_GAS, rho0 = RHO0, mu = MU, grav = GRAVITY;
    float h2 = H_R * H_R, coef = MASS * POLY6;
    cl_int e = 0;
    e |= clSetKernelArg(g_cl.kd, 0, sizeof(cl_mem), &g_cl.b[0]);
    e |= clSetKernelArg(g_cl.kd, 1, sizeof(cl_mem), &g_cl.b[1]);
    e |= clSetKernelArg(g_cl.kd, 2, sizeof(cl_mem), &g_cl.b[2]);
    e |= clSetKernelArg(g_cl.kd, 3, sizeof(cl_mem), &g_cl.b[6]);
    e |= clSetKernelArg(g_cl.kd, 4, sizeof(int), &n);
    e |= clSetKernelArg(g_cl.kd, 5, sizeof(float), &h2);
    e |= clSetKernelArg(g_cl.kd, 6, sizeof(float), &coef);
    if (e != CL_SUCCESS) return false;
    uint64_t global = (uint64_t)n;
    if (clEnqueueNDRangeKernel(g_cl.q, g_cl.kd, 1, nullptr, &global, nullptr, 0, nullptr, nullptr) != CL_SUCCESS) return false;
    e = 0;
    for (int i = 0; i < 6; i++) e |= clSetKernelArg(g_cl.kf, i, sizeof(cl_mem), &g_cl.b[i]);
    e |= clSetKernelArg(g_cl.kf, 6, sizeof(cl_mem), &g_cl.b[6]);
    e |= clSetKernelArg(g_cl.kf, 7, sizeof(cl_mem), &g_cl.b[7]);
    e |= clSetKernelArg(g_cl.kf, 8, sizeof(cl_mem), &g_cl.b[8]);
    e |= clSetKernelArg(g_cl.kf, 9, sizeof(cl_mem), &g_cl.b[9]);
    e |= clSetKernelArg(g_cl.kf, 10, sizeof(int), &n);
    e |= clSetKernelArg(g_cl.kf, 11, sizeof(float), &h);
    e |= clSetKernelArg(g_cl.kf, 12, sizeof(float), &mass);
    e |= clSetKernelArg(g_cl.kf, 13, sizeof(float), &spiky);
    e |= clSetKernelArg(g_cl.kf, 14, sizeof(float), &visc);
    e |= clSetKernelArg(g_cl.kf, 15, sizeof(float), &k);
    e |= clSetKernelArg(g_cl.kf, 16, sizeof(float), &rho0);
    e |= clSetKernelArg(g_cl.kf, 17, sizeof(float), &mu);
    e |= clSetKernelArg(g_cl.kf, 18, sizeof(float), &grav);
    if (e != CL_SUCCESS) return false;
    if (clEnqueueNDRangeKernel(g_cl.q, g_cl.kf, 1, nullptr, &global, nullptr, 0, nullptr, nullptr) != CL_SUCCESS) return false;
    float* dst[4] = {f.ax.data(), f.ay.data(), f.az.data(), f.rho.data()};
    int srcIdx[4] = {7, 8, 9, 6};
    for (int i = 0; i < 4; i++)
        if (clEnqueueReadBuffer(g_cl.q, g_cl.b[srcIdx[i]], 1, 0, bytes, dst[i], 0, nullptr, nullptr) != CL_SUCCESS) return false;
    return clFinish(g_cl.q) == CL_SUCCESS;
}
#endif

// ---------------------------------------------------------------- 繪製（投影、攝影機、文字）
struct View {
    float dist = 2.2f, yaw = 0.6f, pitch = 0.35f;
    bool dragging = false;
    int lastX = 0, lastY = 0;
    void eye(float* e) const {
        e[0] = dist * std::cos(pitch) * std::sin(yaw);
        e[1] = dist * std::sin(pitch);
        e[2] = dist * std::cos(pitch) * std::cos(yaw);
    }
};

static void hudText(const char* str, int x0, int y0) {
    for (int k = 0; str[k]; k++) {
        int ch = (unsigned char)str[k];
        if (ch < 32 || ch >= 127) continue;
        const uint32_t* g = &kFont[(ch - 32) * kFontH];
        for (int r = 0; r < kFontH; r++) {
            uint32_t bits = g[r];
            if (!bits) continue;
            for (int col = 0; col < kFontW; col++)
                if (bits & (1u << (kFontW - 1 - col)))
                    glVertex2f((float)(x0 + k * kFontW + col) + 0.5f, (float)(y0 + r - 2) + 0.5f);
        }
    }
}

static void textLine(int y, float r, float g, float b, const char* fmt, ...) {
    char buf[200];
    std::va_list ap;
    va_start(ap, fmt);
    std::vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    glBegin(GL_POINTS);
    glColor3f(r, g, b);
    hudText(buf, 5, y);
    glEnd();
}

static const char* sourceName(bool clActive) {
    if (!clActive) return "CPU";
#ifdef FLUID_WITH_CL
    if (fa_cl_backend() == 2) return "OpenCL on CPU";
#endif
    return "GPU (OpenCL)";
}

static void fillRect(float x, float y, float w, float h, float r, float g, float b) {
    glBegin(GL_QUADS);
    glColor3f(r, g, b);
    glVertex2f(x, y); glVertex2f(x + w, y); glVertex2f(x + w, y + h); glVertex2f(x, y + h);
    glEnd();
}

static void drawBox(const View& v) {
    (void)v;
    // [-0.5, 0.5]^3 的 12 條邊，每條是一個two-vertex 線圈
    const float c[8][3] = {{-0.5f, -0.5f, -0.5f}, {0.5f, -0.5f, -0.5f}, {0.5f, -0.5f, 0.5f}, {-0.5f, -0.5f, 0.5f},
                           {-0.5f, 0.5f, -0.5f}, {0.5f, 0.5f, -0.5f}, {0.5f, 0.5f, 0.5f}, {-0.5f, 0.5f, 0.5f}};
    const int e[12][2] = {{0, 1}, {1, 2}, {2, 3}, {3, 0}, {4, 5}, {5, 6}, {6, 7}, {7, 4}, {0, 4}, {1, 5}, {2, 6}, {3, 7}};
    glColor3f(0.5f, 0.55f, 0.65f);
    for (int k = 0; k < 12; k++) {
        glBegin(2);   // GL_LINE_LOOP：兩個頂點就是一條線
        glVertex3f(c[e[k][0]][0], c[e[k][0]][1], c[e[k][0]][2]);
        glVertex3f(c[e[k][1]][0], c[e[k][1]][1], c[e[k][1]][2]);
        glEnd();
    }
}

static void drawFrame(const Fluid& f, const View& v, bool hasClCapable, bool clActive, const char* note, float smoothMs, bool showHud) {
    (void)hasClCapable;
    glClearColor(0.02f, 0.03f, 0.06f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glDisable(GL_BLEND);
    glMatrixMode(GL_PROJECTION);
    glLoadIdentity();
    gluPerspective(45.0, 640.0 / 520.0, 0.05, 50.0);
    glMatrixMode(GL_MODELVIEW);
    glLoadIdentity();
    float e[3];
    v.eye(e);
    gluLookAt(e[0], e[1], e[2], 0.0, 0.0, 0.0, 0.0, 1.0, 0.0);
    drawBox(v);
    glPointSize(10.0f);
    glBegin(GL_POINTS);
    for (int i = 0; i < f.n; i++) {
        float x = f.px[i] - 0.5f, y = f.py[i] - 0.5f, z = f.pz[i] - 0.5f;
        float sp = std::sqrt(f.vx[i] * f.vx[i] + f.vy[i] * f.vy[i] + f.vz[i] * f.vz[i]) / 3.0f;
        float t = sp < 0 ? 0 : (sp > 1 ? 1 : sp);
        glColor3f(0.1f + 0.8f * t, 0.35f + 0.6f * t, 0.9f + 0.1f * t);
        glVertex3f(x, y, z);
    }
    glEnd();

    if (!showHud) return;
    glMatrixMode(GL_PROJECTION);
    glLoadIdentity();
    glOrtho(0.0, 640.0, 560.0, 0.0, -1.0, 1.0);
    glMatrixMode(GL_MODELVIEW);
    glLoadIdentity();
    glPointSize(1.0f);
    textLine(5, 1, 1, 1, "%d particles | source: %s | %.1f ms per step | step %d", f.n, sourceName(clActive), (double)smoothMs, f.steps);
    if (note && note[0]) textLine(25, 1.0f, 0.8f, 0.4f, "%s", note);
    textLine(45, 0.667f, 0.667f, 0.667f, "drag rotate  wheel zoom  space shake  P pause  R reset  Esc quit");
#ifdef FLUID_WITH_CL
    // CPU／GPU 按鈕（右上）
    fillRect(500, 8, 60, 20, clActive ? 0.19f : 0.12f, clActive ? 0.19f : 0.48f, clActive ? 0.19f : 0.12f);
    fillRect(570, 8, 60, 20, clActive ? 0.12f : 0.19f, clActive ? 0.48f : 0.19f, clActive ? 0.12f : 0.19f);
    glBegin(GL_POINTS);
    glColor3f(1.0f, 1.0f, 1.0f);
    hudText("CPU", 520, 14);
    hudText("GPU", 590, 14);
    glEnd();
#endif
}

// ---------------------------------------------------------------- 主程式
int main(int argc, char** argv) {
    long maxFrames = argc >= 2 ? std::strtol(argv[1], nullptr, 10) : 0;
    int side = argc >= 3 ? std::atoi(argv[2]) : 10;
    if (side < 6) side = 6;
    if (side > 14) side = 14;

    Fluid f;
    f.init(side);
    bool clActive = false;
    char note[200] = "";
#ifdef FLUID_WITH_CL
    char why[200] = "";
    if (clSetupFluid(why, sizeof why)) {
        clActive = true;
    } else {
        std::snprintf(note, sizeof note, "GPU unavailable: %s (staying on CPU)", why);
    }
#endif
    View view;
    bool paused = false, dragging = false;
    float smooth = 0.0f;
    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("Fluid 3D (SPH)", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 640, 560, SDL_WINDOW_SHOWN | SDL_WINDOW_OPENGL);
    void* ctx = SDL_GL_CreateContext(win);
    SDL_GL_SetSwapInterval(1);
    glEnable(GL_POINT_SMOOTH);

    long frames = 0;
    bool running = true;
    while (running) {
        SDL_Event ev;
        while (SDL_PollEvent(&ev)) {
            if (ev.type == SDL_QUIT) { running = false; break; }
            if (ev.type == SDL_KEYDOWN) {
                int sc = sdl_event_scancode(&ev);
                if (sc == 41) { running = false; break; }                         // Esc
                if (sc == 44) f.shake();                                          // 空白
                else if (sc == 19) paused = !paused;                              // P
                else if (sc == 21) { f.init(side); note[0] = 0; }                // R
            } else if (ev.type == SDL_MOUSEBUTTONDOWN || ev.type == SDL_MOUSEBUTTONUP) {
                int mx = sdl_event_i32(&ev, 20), my = sdl_event_i32(&ev, 24);
                if (ev.type == SDL_MOUSEBUTTONDOWN) {
                    dragging = true; view.dragging = true; view.lastX = mx; view.lastY = my;
#ifdef FLUID_WITH_CL
                    if (my >= 8 && my <= 28 && mx >= 500 && mx <= 630) {
                        if (mx < 570) { clActive = false; note[0] = 0; }
                        else if (g_cl.ready) { clActive = true; note[0] = 0; }
                        else std::snprintf(note, sizeof note, "GPU unavailable: staying on CPU");
                    }
#endif
                } else {
                    dragging = false; view.dragging = false;
                }
            } else if (ev.type == SDL_MOUSEMOTION && dragging) {
                int mx = sdl_event_i32(&ev, 20), my = sdl_event_i32(&ev, 24);
                view.yaw += (float)(mx - view.lastX) * 0.01f;
                view.pitch += (float)(my - view.lastY) * 0.01f;
                if (view.pitch > 1.5f) view.pitch = 1.5f;
                if (view.pitch < -1.5f) view.pitch = -1.5f;
                view.lastX = mx; view.lastY = my;
            } else if (ev.type == SDL_MOUSEWHEEL) {
                view.dist *= (sdl_event_i32(&ev, 20) > 0) ? 0.9f : 1.1f;
            }
        }
        if (!running) break;

        if (!paused) {
            uint32_t t0 = SDL_GetTicks();
            bool ok = true;
#ifdef FLUID_WITH_CL
            if (clActive) ok = forcesGpu(f);
            if (clActive && !ok) {
                std::snprintf(note, sizeof note, "the GPU kernels failed: back to CPU");
                clActive = false;
            }
#endif
            if (!clActive) f.forcesCpu();
            f.integrate();
            f.lastMs = (float)(SDL_GetTicks() - t0);
            smooth = (smooth == 0.0f) ? f.lastMs : 0.9f * smooth + 0.1f * f.lastMs;
        }
        drawFrame(f, view, true, clActive, note, smooth, true);
        SDL_GL_SwapWindow(win);
        SDL_Delay(16);

        frames++;
        if (maxFrames > 0 && frames >= maxFrames) break;
    }
    std::printf("fluid frames=%ld n=%d steps=%d device=%s\n", frames, f.n, f.steps, clActive ? "gpu" : "cpu");

#ifdef FLUID_WITH_CL
    if (g_cl.ready) {
        for (int i = 0; i < 10; i++) clReleaseMemObject(g_cl.b[i]);
        clReleaseKernel(g_cl.kd); clReleaseKernel(g_cl.kf); clReleaseProgram(g_cl.prog);
        clReleaseCommandQueue(g_cl.q); clReleaseContext(g_cl.ctx);
    }
#endif
    SDL_GL_DeleteContext(ctx);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
