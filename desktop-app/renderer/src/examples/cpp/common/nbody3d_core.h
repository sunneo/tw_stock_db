// 3D N-body 重力模擬（C++ 版，對應 llc/gpgpu/nbody3d.ll；參考 examples/python/gpgpu/nbody3d.py 與 sdlmm/exams/nbody3d.c）。
// 每幀 O(N²) 的兩兩引力，在 CPU（wasm）上算；nbody3d_cl.cpp 把這一步換成 OpenCL 核心。
// 用法：nbody3d [N=3072] [LOOP=2000] [frames=0（0＝不結束）]
// 物理：F = G·m_j·r / (r²+ε²)^(3/2)，v += Σ·dt，位置 += clampf(v, MIN_V, MAX_V)·dt（C 的軟限速）；質量 200..299。
// 每 LOOP 幀印 "N 秒數"（printf "%d %f"），隨機換 MAX_X/Y/Z、MAX_V、Gravity、Softening 重來。
// 操作：拖曳畫面或方向鍵＝旋轉；＋／－＝縮放；C＝攝影機追蹤；R＝每個週期隨機模擬係數；H＝覆蓋層；覆蓋層的兩個滑桿設係數（0..2）與粒子大小（5..200）。
#include <cmath>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include "sdl2_min.h"
#include "gl_min.h"
#include "font7x13.h"
#include "np_random.h"
#ifdef NBODY_WITH_CL
#include "opencl_min.h"
// 終端機提供的查詢：上一次核心實際跑在哪（2＝CPU；其他值＝GPU）
extern "C" int fa_cl_backend(void);
#endif

static const int SCREENX = 1400, SCREENY = 800;   // 隨機盒子的範圍（與 Python 版相同）
static const int WIN_W = 780, WIN_H = 560;        // 3D 畫面與覆蓋層的尺寸
static const int MAXN = 8192;
static const float MIN_VELOCITY = 1.0f;
static const float PARTICLE_MIN = 5.0f, PARTICLE_MAX = 200.0f, PARTICLE_DEFAULT = 15.0f;
static const float MOUSE_SENS = 0.005f;
static const float CAM_AX_MAX = 1.5f, CAM_AX_MIN = -1.5f, CAM_SPEED = 0.1f;
static const int SL_X = 320, SL_W = 400, SL_SIM_Y = 25, SL_PART_Y = 65, SL_H = 15;
static const int BTN_Y = 122, BTN_H = 20;
static const int BTN_CPU_X = 140, BTN_GPU_X = 200, BTN_W = 50;
static const uint32_t GLOW[10] = {0xFFFF00, 0xFFFF40, 0xFFFF80, 0xFFFFC0, 0xFFFFFF, 0xE0E000, 0xC0C000, 0xFFFF60, 0xFFFFA0, 0xFFFFE0};

// 亂數與 numpy.random.RandomState(seed) 位元相同（見 common/np_random.h），抽取順序與 nbody3d.py 一致
static NpRandom g_rng(1);
static float clampf(float v, float lo, float hi) {   // C 的 clampf：超過上限／下限時往限制移回一半，不是截斷
    if (v > hi) v = (v + hi) * 0.5f;
    if (v < lo) v = (v + lo) * 0.5f;
    return v;
}

// ---------------------------------------------------------------- 模擬
struct Sim {
    int n = 3072;
    int loops = 2000;
    int loop = 0;
    float dt = 0.02f;                 // simulatetime_factor
    bool randomFactor = false;
    double maxX = 0, maxY = 0, maxZ = 0, maxV = 0, gravity = 0, softening = 0, soft2 = 0;   // Python 版是 float64，用到 float32 陣列時才轉型
    float cx = 0, cy = 0, cz = 0;     // 叢集中心（findClusterCenter）
    int device = 0;                   // 0＝CPU，1＝GPU（OpenCL）
    bool gpuOk = false;
    char note[200] = "";
    double lastMs = 0.0;
    uint32_t cycleStart = 0;
    std::vector<float> x, y, z, vx, vy, vz, ms, pot, sx, sy, sz;

    // Randomize_Parameters()：與 Python 的 randomize() 相同的順序與範圍
    void randomize() {
        maxX = g_rng.uniform(10.0, (double)SCREENX);
        maxY = g_rng.uniform(10.0, (double)SCREENY);
        maxZ = g_rng.uniform(10.0, (double)(SCREENX > SCREENY ? SCREENX : SCREENY));
        maxV = g_rng.uniform(10.0, SCREENY / 2.0);
        gravity = g_rng.uniform(10.0, 60.0);
        softening = g_rng.uniform(50.0, 200.0);
        soft2 = softening * softening;
    }
    // init_bodies()：先 x 全部、再 y 全部、再 z 全部（numpy 的陣列抽取順序），最後質量 randint(200, 300)
    void init() {
        x.assign(n, 0); y.assign(n, 0); z.assign(n, 0);
        vx.assign(n, 0); vy.assign(n, 0); vz.assign(n, 0);
        ms.assign(n, 0); pot.assign(n, 0);
        sx.assign(n, 0); sy.assign(n, 0); sz.assign(n, 0);
        for (int i = 0; i < n; i++) x[i] = (float)g_rng.uniform(0.0, maxX);
        for (int i = 0; i < n; i++) y[i] = (float)g_rng.uniform(0.0, maxY);
        for (int i = 0; i < n; i++) z[i] = (float)g_rng.uniform(0.0, maxZ);
        for (int i = 0; i < n; i++) ms[i] = (float)g_rng.randint(200, 300);
        loop = 0;
        cycleStart = SDL_GetTicks();
    }
    void pairwiseCpu() {
        const float soft2f = (float)soft2, gf = (float)gravity;
        for (int i = 0; i < n; i++) {
            float ax = 0, ay = 0, az = 0, p = 0;
            float xi = x[i], yi = y[i], zi = z[i];
            for (int j = 0; j < n; j++) {
                if (j == i) continue;
                float dx = x[j] - xi, dy = y[j] - yi, dz = z[j] - zi;
                float inv = 1.0f / std::sqrt(dx * dx + dy * dy + dz * dz + soft2f);
                float s = gf * ms[j] * inv * inv * inv;
                ax += s * dx; ay += s * dy; az += s * dz;
                p += ms[j] * inv;
            }
            sx[i] = ax; sy[i] = ay; sz[i] = az; pot[i] = p;
        }
    }
    void clusterCenter();
    void setDevice(int d);
};

#ifdef NBODY_WITH_CL
// ---------------------------------------------------------------- OpenCL：兩兩引力的核心（每個粒子 i 一個工作項目）
static const char* kPairSrc =
    "__kernel void accel(__global const float* px, __global const float* py, __global const float* pz, __global const float* m,\n"
    "                    __global float* sx, __global float* sy, __global float* sz, __global float* pot,\n"
    "                    int n, float soft2, float g) {\n"
    "  int i = get_global_id(0);\n"
    "  if (i < n) {\n"
    "    float xi = px[i], yi = py[i], zi = pz[i];\n"
    "    float ax = 0.0f, ay = 0.0f, az = 0.0f, pt = 0.0f;\n"
    "    for (int j = 0; j < n; j++) {\n"
    "      if (j != i) {\n"
    "        float dx = px[j] - xi, dy = py[j] - yi, dz = pz[j] - zi;\n"
    "        float mj = m[j];\n"
    "        float inv = 1.0f / sqrt(dx * dx + dy * dy + dz * dz + soft2);\n"
    "        float s = g * mj * inv * inv * inv;\n"
    "        ax += s * dx; ay += s * dy; az += s * dz;\n"
    "        pt += mj * inv;\n"
    "      }\n"
    "    }\n"
    "    sx[i] = ax; sy[i] = ay; sz[i] = az; pot[i] = pt;\n"
    "  }\n"
    "}\n";

struct ClState {
    bool ready = false;
    cl_context ctx = nullptr;
    cl_command_queue q = nullptr;
    cl_program prog = nullptr;
    cl_kernel k = nullptr;
    cl_mem b[8] = {nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr};   // x y z m sx sy sz pot
};
static ClState g_cl;

static bool clSetup(char* why, size_t whyLen) {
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
    const char* srcs[1] = {kPairSrc};
    g_cl.prog = clCreateProgramWithSource(g_cl.ctx, 1, srcs, nullptr, &err);
    if (err != CL_SUCCESS || clBuildProgram(g_cl.prog, 1, &dev, nullptr, nullptr, nullptr) != CL_SUCCESS) {
        std::snprintf(why, whyLen, "OpenCL build failed");
        return false;
    }
    g_cl.k = clCreateKernel(g_cl.prog, "accel", &err);
    if (err != CL_SUCCESS) { std::snprintf(why, whyLen, "clCreateKernel %d", (int)err); return false; }
    size_t bytes = sizeof(float) * (size_t)MAXN;
    for (int i = 0; i < 8; i++) {
        g_cl.b[i] = clCreateBuffer(g_cl.ctx, CL_MEM_READ_WRITE, bytes, nullptr, &err);
        if (err != CL_SUCCESS) { std::snprintf(why, whyLen, "clCreateBuffer %d", (int)err); return false; }
    }
    g_cl.ready = true;
    return true;
}

// 回傳 true：成功在 GPU 上算完；false：呼叫端改用 CPU
static bool pairwiseGpu(Sim& s) {
    int n = s.n;
    size_t bytes = sizeof(float) * (size_t)n;
    const float* src[4] = {s.x.data(), s.y.data(), s.z.data(), s.ms.data()};
    for (int i = 0; i < 4; i++)
        if (clEnqueueWriteBuffer(g_cl.q, g_cl.b[i], 1, 0, bytes, src[i], 0, nullptr, nullptr) != CL_SUCCESS) return false;
    cl_int e = 0;
    e |= clSetKernelArg(g_cl.k, 0, sizeof(cl_mem), &g_cl.b[0]);
    e |= clSetKernelArg(g_cl.k, 1, sizeof(cl_mem), &g_cl.b[1]);
    e |= clSetKernelArg(g_cl.k, 2, sizeof(cl_mem), &g_cl.b[2]);
    e |= clSetKernelArg(g_cl.k, 3, sizeof(cl_mem), &g_cl.b[3]);
    e |= clSetKernelArg(g_cl.k, 4, sizeof(cl_mem), &g_cl.b[4]);
    e |= clSetKernelArg(g_cl.k, 5, sizeof(cl_mem), &g_cl.b[5]);
    e |= clSetKernelArg(g_cl.k, 6, sizeof(cl_mem), &g_cl.b[6]);
    e |= clSetKernelArg(g_cl.k, 7, sizeof(cl_mem), &g_cl.b[7]);
    int nn = n;
    float soft2 = s.soft2, g = s.gravity;
    e |= clSetKernelArg(g_cl.k, 8, sizeof(int), &nn);
    e |= clSetKernelArg(g_cl.k, 9, sizeof(float), &soft2);
    e |= clSetKernelArg(g_cl.k, 10, sizeof(float), &g);
    if (e != CL_SUCCESS) return false;
    uint64_t global = (uint64_t)n;   // NDRange 用 uint64_t（見 opencl_min.h 的 ABI 註解）
    if (clEnqueueNDRangeKernel(g_cl.q, g_cl.k, 1, nullptr, &global, nullptr, 0, nullptr, nullptr) != CL_SUCCESS) return false;
    float* dst[4] = {s.sx.data(), s.sy.data(), s.sz.data(), s.pot.data()};
    for (int i = 0; i < 4; i++)
        if (clEnqueueReadBuffer(g_cl.q, g_cl.b[4 + i], 1, 0, bytes, dst[i], 0, nullptr, nullptr) != CL_SUCCESS) return false;
    return clFinish(g_cl.q) == CL_SUCCESS;
}
#endif

void Sim::setDevice(int d) {
    note[0] = 0;
#ifdef NBODY_WITH_CL
    if (d == 1 && !gpuOk) {
        std::snprintf(note, sizeof note, "GPU unavailable (OpenCL not set up): staying on CPU");
        d = 0;
    }
#else
    if (d == 1) {
        std::snprintf(note, sizeof note, "GPU: run nbody3d_cl (OpenCL) instead; staying on CPU");
        d = 0;
    }
#endif
    device = d;
}

void Sim::clusterCenter() {
    int k = 0;
    for (int i = 1; i < n; i++) if (pot[i] > pot[k]) k = i;   // argmax
    float sw = 0, sxx = 0, syy = 0, szz = 0;
    for (int i = 0; i < n; i++) {
        float dx = x[i] - x[k], dy = y[i] - y[k], dz = z[i] - z[k];
        float d = std::sqrt(dx * dx + dy * dy + dz * dz);
        if (d < 100.0f) {
            float w = ms[i] / (d + 1.0f);
            sw += w; sxx += x[i] * w; syy += y[i] * w; szz += z[i] * w;
        }
    }
    if (sw > 0) { cx = sxx / sw; cy = syy / sw; cz = szz / sw; }
    else { cx = x[k]; cy = y[k]; cz = z[k]; }
}

// ---------------------------------------------------------------- 攝影機與輸入
struct Cam {
    float dist = 50.0f, ax = 0.3f, ay = 0.0f;
    float tDist = 50.0f, tAx = 0.3f, tAy = 0.0f;
    bool tracking = true;
    float snapX = 0, snapY = 0, snapZ = 0;
    bool dragging = false;
    int lastX = 0, lastY = 0;
    void update() {
        if (tracking) {
            ax += (tAx - ax) * CAM_SPEED;
            ay += (tAy - ay) * CAM_SPEED;
            dist += (tDist - dist) * CAM_SPEED;
        } else {
            tAx = ax; tAy = ay; tDist = dist;
        }
    }
    void eye(float* e) const {
        e[0] = dist * std::sin(ay) * std::cos(ax);
        e[1] = dist * std::sin(ax);
        e[2] = -dist * std::cos(ay) * std::cos(ax);
    }
    void toggleTracking(float cx, float cy, float cz) {
        tracking = !tracking;
        if (tracking) {
            snapX = cx; snapY = cy; snapZ = cz;   // 快照叢集中心，攝影機才不會晃
            tAx = 0.3f; tAy = 0.0f; tDist = 50.0f;
        }
    }
    void manual() { tracking = false; }
};

static bool inside(int x, int y, int bx, int by, int bw, int bh) { return x >= bx && x <= bx + bw && y >= by && y <= by + bh; }
static bool inSlider(int x, int y) {
    return x >= SL_X && x <= SL_X + SL_W && ((y >= SL_SIM_Y && y < SL_SIM_Y + SL_H) || (y >= SL_PART_Y && y < SL_PART_Y + SL_H));
}

// ---------------------------------------------------------------- 繪製
static void drawScene(const Sim& s, const Cam& cam, float size, float ctrX, float ctrY, float ctrZ) {
    glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
    glClear(GL_COLOR_BUFFER_BIT);
    glDisable(GL_DEPTH_TEST);
    glMatrixMode(GL_PROJECTION);
    glLoadIdentity();
    gluPerspective(0.78 * 180.0 / 3.14159265, (double)WIN_W / (double)WIN_H, 0.1, 5000.0);
    glMatrixMode(GL_MODELVIEW);
    glLoadIdentity();
    float e[3];
    cam.eye(e);
    gluLookAt(e[0], e[1], e[2], 0.0, 0.0, 0.0, 0.0, 1.0, 0.0);
    float att[3] = {0.0f, 0.0f, 1.0f / 2500.0f};   // GL_POINT_DISTANCE_ATTENUATION：大小隨距離反比（ref＝50）
    glEnable(GL_BLEND);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE);
    glEnable(GL_POINT_SMOOTH);
    glPointSize(size);
    glPointParameterfv(GL_POINT_DISTANCE_ATTENUATION, att);
    glBegin(GL_POINTS);
    for (int i = 0; i < s.n; i++) {
        uint32_t c = GLOW[i % 10];
        glColor4f(((c) & 0xFF) / 255.0f, ((c >> 8) & 0xFF) / 255.0f, ((c >> 16) & 0xFF) / 255.0f, 0.5f);
        glVertex3f((s.x[i] - ctrX) * 0.1f, (s.y[i] - ctrY) * 0.1f, (s.z[i] - ctrZ) * 0.1f);
    }
    glEnd();
    glDisable(GL_BLEND);
}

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

static void label(int x, int y, const char* str) {
    glBegin(GL_POINTS);
    glColor3f(1.0f, 1.0f, 1.0f);
    hudText(str, x, y);
    glEnd();
}

static void line(const Sim& s, int y, float r, float g, float b, const char* fmt, ...) {
    (void)s;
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

static void fillRect(float x, float y, float w, float h, float r, float g, float b) {
    glBegin(GL_QUADS);
    glColor3f(r, g, b);
    glVertex2f(x, y); glVertex2f(x + w, y); glVertex2f(x + w, y + h); glVertex2f(x, y + h);
    glEnd();
}

static void drawHud(const Sim& s, const Cam& cam, float size, float ms, bool showHelp) {
    glMatrixMode(GL_PROJECTION);
    glLoadIdentity();
    glOrtho(0.0, (double)WIN_W, (double)WIN_H, 0.0, -1.0, 1.0);
    glMatrixMode(GL_MODELVIEW);
    glLoadIdentity();
    glDisable(GL_BLEND);
    glPointSize(1.0f);
    float att[3] = {0.0f, 0.0f, 0.0f};
    glPointParameterfv(GL_POINT_DISTANCE_ATTENUATION, att);
    if (!showHelp) return;

    const float W3[3] = {1.0f, 1.0f, 1.0f}, G3[3] = {0.667f, 0.667f, 0.667f}, Y3[3] = {1.0f, 0.8f, 0.4f};
    const char* onOff = s.randomFactor ? "on" : "off";
    char buf[200];
    std::snprintf(buf, sizeof buf, "[%-3d/%-3d] step: %.3f s  bodies:%d", s.loop, s.loops, (double)(ms / 1000.0f), s.n);
    line(s, 5, W3[0], W3[1], W3[2], "%s", buf);
    line(s, 25, W3[0], W3[1], W3[2], "simulate factor: %-3.5f", (double)s.dt);
    line(s, 45, W3[0], W3[1], W3[2], "random factor: %s[r]", onOff);
    line(s, 65, W3[0], W3[1], W3[2], "particle size: %-3.1f", (double)size);
    line(s, 85, W3[0], W3[1], W3[2], "cam dist:%.1f angle:(%.2f,%.2f)", (double)cam.dist, (double)cam.ax, (double)cam.ay);
    line(s, 105, W3[0], W3[1], W3[2], "camera tracking: %s[C]", cam.tracking ? "on" : "off");
    line(s, 125, W3[0], W3[1], W3[2], "compute source:");
    if (s.note[0]) line(s, 145, Y3[0], Y3[1], Y3[2], "%s", s.note);
#ifdef NBODY_WITH_CL
    else if (s.device == 1 && fa_cl_backend() == 2) line(s, 145, Y3[0], Y3[1], Y3[2], "OpenCL kernel running on CPU (no GPU)");
#endif
    else if (s.device == 1) line(s, 145, Y3[0], Y3[1], Y3[2], "GPU: OpenCL kernel (pairwise)");
    else line(s, 145, W3[0], W3[1], W3[2], "CPU: wasm integration");
    line(s, 165, G3[0], G3[1], G3[2], "MAX_X:%.1f MAX_Y:%.1f MAX_Z:%.1f", (double)s.maxX, (double)s.maxY, (double)s.maxZ);
    line(s, 185, G3[0], G3[1], G3[2], "MAX_Vel:%.1f Grav:%.1f Soft:%.1f", (double)s.maxV, (double)s.gravity, (double)s.softening);
    line(s, 205, G3[0], G3[1], G3[2], "[h]help [+/-]zoom [arrows/mouse]rotate [C]track");

    // 滑桿與按鈕：填色的方塊
    float fracSim = s.dt / 2.0f, fracPart = (size - PARTICLE_MIN) / (PARTICLE_MAX - PARTICLE_MIN);
    fillRect((float)SL_X, (float)SL_SIM_Y, SL_W * fracSim, (float)SL_H, 0.99f, 0.99f, 0.0f);
    fillRect((float)SL_X, (float)SL_PART_Y, SL_W * fracPart, (float)SL_H, 0.0f, 1.0f, 0.0f);
    fillRect((float)BTN_CPU_X, (float)BTN_Y, (float)BTN_W, (float)BTN_H, s.device == 0 ? 0.12f : 0.19f, s.device == 0 ? 0.48f : 0.19f, s.device == 0 ? 0.12f : 0.19f);
    fillRect((float)BTN_GPU_X, (float)BTN_Y, (float)BTN_W, (float)BTN_H, s.device == 1 ? 0.12f : 0.19f, s.device == 1 ? 0.48f : 0.19f, s.device == 1 ? 0.12f : 0.19f);
    // 白色外框：四條 1 像素的細長方塊
    struct Box { int x, y, w, h; };
    const Box frames[] = {
        {SL_X, SL_SIM_Y, SL_W, SL_H}, {SL_X, SL_PART_Y, SL_W, SL_H},
        {BTN_CPU_X, BTN_Y, BTN_W, BTN_H}, {BTN_GPU_X, BTN_Y, BTN_W, BTN_H}};
    for (const Box& b : frames) {
        fillRect((float)b.x, (float)b.y, (float)b.w, 1.0f, 1, 1, 1);
        fillRect((float)b.x, (float)(b.y + b.h), (float)b.w, 1.0f, 1, 1, 1);
        fillRect((float)b.x, (float)b.y, 1.0f, (float)b.h, 1, 1, 1);
        fillRect((float)(b.x + b.w), (float)b.y, 1.0f, (float)b.h, 1, 1, 1);
    }
    // 按鈕與滑桿的文字
    label(BTN_CPU_X + 14, BTN_Y + 6, "CPU");
    label(BTN_GPU_X + 14, BTN_Y + 6, "GPU");
}

// ---------------------------------------------------------------- 主程式
int main(int argc, char** argv) {
    int n = argc >= 2 ? std::atoi(argv[1]) : 3072;
    int loops = argc >= 3 ? std::atoi(argv[2]) : 2000;
    long maxFrames = argc >= 4 ? std::strtol(argv[3], nullptr, 10) : 0;
    uint32_t seed = argc >= 5 ? (uint32_t)std::strtoul(argv[4], nullptr, 10) : 1u;   // --seed（預設 1，與 Python 相同）
    if (n < 16) n = 16;
    if (n > MAXN) n = MAXN;
    if (loops < 1) loops = 2000;

    Sim s;
    s.n = n;
    s.loops = loops;
    g_rng.init(seed);
    s.randomize();
    s.init();
    if (argc >= 6 && std::strcmp(argv[5], "dump") == 0) {   // 測試用：跑 steps 步（不畫圖）後印出狀態，與 Python 的 Sim 比對
        int steps = argc >= 7 ? std::atoi(argv[6]) : 0;
        std::printf("max_x %.17g max_y %.17g max_z %.17g max_v %.17g gravity %.17g softening %.17g\n",
                    s.maxX, s.maxY, s.maxZ, s.maxV, s.gravity, s.softening);
        for (int k = 0; k < steps; k++) {
            s.pairwiseCpu();
            float dt = s.dt;
            for (int i = 0; i < s.n; i++) {
                s.vx[i] += s.sx[i] * dt; s.vy[i] += s.sy[i] * dt; s.vz[i] += s.sz[i] * dt;
                s.x[i] += clampf(s.vx[i], MIN_VELOCITY, (float)s.maxV) * dt;
                s.y[i] += clampf(s.vy[i], MIN_VELOCITY, (float)s.maxV) * dt;
                s.z[i] += clampf(s.vz[i], MIN_VELOCITY, (float)s.maxV) * dt;
            }
        }
        for (int i = 0; i < s.n; i++)
            std::printf("body %d x %.9g y %.9g z %.9g m %.9g\n", i, (double)s.x[i], (double)s.y[i], (double)s.z[i], (double)s.ms[i]);
        return 0;
    }
    s.setDevice(0);
#ifdef NBODY_WITH_CL
    char why[200] = "";
    if (clSetup(why, sizeof why)) {
        s.gpuOk = true;
        s.setDevice(1);
    } else {
        std::snprintf(s.note, sizeof s.note, "GPU unavailable: %s (staying on CPU)", why);
    }
#endif

    Cam cam;
    cam.snapX = s.maxX / 2.0f; cam.snapY = s.maxY / 2.0f; cam.snapZ = s.maxZ / 2.0f;   // 第一幀就在盒子中央
    float size = PARTICLE_DEFAULT;
    bool showHelp = true;
    bool running = true;
    float ms = 0.0f;
    int pressed = 0;   // 0 無、1 模擬滑桿、2 粒子滑桿、3 攝影機、4 按鈕
    long frames = 0;

    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("[3D] NBody-Simulation", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, WIN_W, WIN_H, SDL_WINDOW_SHOWN | SDL_WINDOW_OPENGL);
    void* ctx = SDL_GL_CreateContext(win);
    SDL_GL_SetSwapInterval(1);

    while (running) {
        SDL_Event ev;
        while (SDL_PollEvent(&ev)) {
            if (ev.type == SDL_QUIT) { running = false; break; }
            if (ev.type == SDL_KEYDOWN) {
                int sc = sdl_event_scancode(&ev);
                if (sc == 41) { running = false; break; }                    // Esc
                if (sc == 21) s.randomFactor = !s.randomFactor;               // R
                else if (sc == 11) showHelp = !showHelp;                      // H
                else if (sc == 6) cam.toggleTracking(s.cx, s.cy, s.cz);       // C（快照叢集中心）
                else if (sc == 46 || sc == 87) { cam.dist -= 3.0f; cam.manual(); }   // = ／ 小鍵盤 +
                else if (sc == 45 || sc == 86) { cam.dist += 3.0f; cam.manual(); }   // - ／ 小鍵盤 -
                else if (sc == 82) { cam.ax += 0.1f; cam.manual(); }          // 上
                else if (sc == 81) { cam.ax -= 0.1f; cam.manual(); }          // 下
                else if (sc == 80) { cam.ay -= 0.1f; cam.manual(); }          // 左
                else if (sc == 79) { cam.ay += 0.1f; cam.manual(); }          // 右
            } else if (ev.type == SDL_MOUSEBUTTONDOWN || ev.type == SDL_MOUSEBUTTONUP || ev.type == SDL_MOUSEMOTION) {
                int mx = sdl_event_i32(&ev, 20), my = sdl_event_i32(&ev, 24);
                if (ev.type == SDL_MOUSEBUTTONDOWN) {
                    if (showHelp && inSlider(mx, my)) {
                        pressed = my < SL_PART_Y ? 1 : 2;
                    } else if (showHelp && (inside(mx, my, BTN_CPU_X, BTN_Y, BTN_W, BTN_H) || inside(mx, my, BTN_GPU_X, BTN_Y, BTN_W, BTN_H))) {
                        pressed = 4;
                        s.setDevice(inside(mx, my, BTN_CPU_X, BTN_Y, BTN_W, BTN_H) ? 0 : 1);
                    } else {
                        pressed = 3;
                        cam.dragging = true; cam.lastX = mx; cam.lastY = my;
                    }
                } else if (ev.type == SDL_MOUSEBUTTONUP) {
                    cam.dragging = false;
                    pressed = 0;
                } else if (ev.type == SDL_MOUSEMOTION) {
                    if (pressed == 1 || pressed == 2) {
                        if (pressed == 1) s.dt = 2.0f * (float)(mx - SL_X) / (float)SL_W;
                        else size = PARTICLE_MIN + (PARTICLE_MAX - PARTICLE_MIN) * (float)(mx - SL_X) / (float)SL_W;
                    } else if (pressed == 3 && cam.dragging) {
                        cam.ay += (float)(mx - cam.lastX) * MOUSE_SENS;
                        cam.ax -= (float)(my - cam.lastY) * MOUSE_SENS;
                        if (cam.ax > CAM_AX_MAX) cam.ax = CAM_AX_MAX;
                        if (cam.ax < CAM_AX_MIN) cam.ax = CAM_AX_MIN;
                        cam.lastX = mx; cam.lastY = my;
                        cam.manual();
                    }
                }
                if (ev.type == SDL_MOUSEBUTTONDOWN && (pressed == 1 || pressed == 2)) {
                    if (pressed == 1) s.dt = 2.0f * (float)(mx - SL_X) / (float)SL_W;
                    else size = PARTICLE_MIN + (PARTICLE_MAX - PARTICLE_MIN) * (float)(mx - SL_X) / (float)SL_W;
                }
            }
        }
        if (!running) break;

        // ---- 一幀：模擬 → 攝影機 → 畫面 → 覆蓋層
        cam.update();
        uint32_t t0 = SDL_GetTicks();
        if (s.device == 1) {
#ifdef NBODY_WITH_CL
            if (!pairwiseGpu(s)) {
                std::snprintf(s.note, sizeof s.note, "the GPU kernel failed: back to CPU");
                s.device = 0;
                s.pairwiseCpu();
            }
#endif
        } else {
            s.pairwiseCpu();
        }
        float dt = s.dt;
        for (int i = 0; i < s.n; i++) {
            s.vx[i] += s.sx[i] * dt; s.vy[i] += s.sy[i] * dt; s.vz[i] += s.sz[i] * dt;
            s.x[i] += clampf(s.vx[i], MIN_VELOCITY, s.maxV) * dt;
            s.y[i] += clampf(s.vy[i], MIN_VELOCITY, s.maxV) * dt;
            s.z[i] += clampf(s.vz[i], MIN_VELOCITY, s.maxV) * dt;
        }
        s.clusterCenter();
        s.loop++;
        if (s.loop >= s.loops) {
            double secs = (double)(SDL_GetTicks() - s.cycleStart) / 1000.0;
            std::printf("%d %f\n", s.n, secs);
            if (s.randomFactor) s.dt = (float)g_rng.uniform(0.0, 1.0);
            s.randomize();
            s.init();
            if (cam.tracking) { cam.snapX = s.maxX / 2.0f; cam.snapY = s.maxY / 2.0f; cam.snapZ = s.maxZ / 2.0f; }
        }
        ms = (float)(SDL_GetTicks() - t0);
        s.lastMs = ms;

        float ctrX, ctrY, ctrZ;
        if (cam.tracking) { ctrX = cam.snapX; ctrY = cam.snapY; ctrZ = cam.snapZ; }
        else { ctrX = s.maxX / 2.0f; ctrY = s.maxY / 2.0f; ctrZ = s.maxZ / 2.0f; }
        drawScene(s, cam, size, ctrX, ctrY, ctrZ);
        drawHud(s, cam, size, ms, showHelp);
        SDL_GL_SwapWindow(win);
        SDL_Delay(1);   // 與 llc 版相同：只讓出事件迴圈，畫面更新率由 swap interval 控制

        frames++;
        if (maxFrames > 0 && frames >= maxFrames) break;
    }
    std::printf("nbody frames=%ld n=%d device=%s%s%s\n", frames, s.n, s.device == 1 ? "gpu" : "cpu", s.note[0] ? " note: " : "", s.note);

#ifdef NBODY_WITH_CL
    if (g_cl.ready) {
        for (int i = 0; i < 8; i++) clReleaseMemObject(g_cl.b[i]);
        clReleaseKernel(g_cl.k); clReleaseProgram(g_cl.prog);
        clReleaseCommandQueue(g_cl.q); clReleaseContext(g_cl.ctx);
    }
#endif
    SDL_GL_DeleteContext(ctx);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
