// OpenCL 與 OpenGL 的標準互通（cl_khr_gl_sharing，對應 llc/gpgpu/interop_cl_gl.ll）。
// OpenCL 核心每幀把點的位置寫進與 OpenGL 共享的頂點緩衝區，OpenGL 用 glDrawArrays(GL_POINTS) 直接畫。
// 用法：interop_cl_gl [點數=4096] [跑幾幀後結束=0（不結束）]    Esc 或關視窗離開
// 結束時印 "interop OK frames=<幀數> n=<點數> checksum=<小數>"；checksum 是最後一幀位置讀回的總和（只在結束時讀回一次）。
#include <cstdio>
#include <cstdlib>
#include "../common/sdl2_min.h"
#include "../common/gl_min.h"
#include "../common/opencl_min.h"

static const char* kSrc =
    "__kernel void wave(__global float* v, float t, int n) {\n"
    "  int i = get_global_id(0);\n"
    "  if (i < n * 3) {\n"
    "    int p = i / 3;\n"
    "    int c = i - p * 3;\n"
    "    float a = p * 0.0613f;\n"
    "    float w = c == 0 ? a * 3.0f + t : (c == 1 ? a * 2.0f + t * 1.3f : a + t * 0.7f);\n"
    "    v[i] = 0.8f * sin(w);\n"
    "  }\n"
    "}\n";

int main(int argc, char** argv) {
    int n = argc >= 2 ? std::atoi(argv[1]) : 4096;
    if (n <= 0) n = 4096;
    long maxFrames = argc >= 3 ? std::strtol(argv[2], nullptr, 10) : 0;

    if (SDL_Init(SDL_INIT_VIDEO) != 0) { std::printf("SDL_Init 失敗\n"); return 1; }
    void* win = SDL_CreateWindow("OpenCL-OpenGL interop", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, 640, 480, SDL_WINDOW_OPENGL);
    void* ctx = SDL_GL_CreateContext(win);

    // 標準 OpenGL：建立頂點緩衝區（內容由 OpenCL 填，資料指標給 nullptr）
    uint32_t vbo = 0;
    size_t bytes = (size_t)n * 12;
    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, bytes, nullptr, GL_DYNAMIC_DRAW);

    // 標準 OpenCL：平台、裝置、上下文、佇列，並把 GL 緩衝區包成 CL 記憶體物件
    cl_int err = CL_SUCCESS, r0, r1;
    cl_platform_id plat = nullptr;
    cl_device_id dev = nullptr;
    r0 = clGetPlatformIDs(1, &plat, nullptr);
    r1 = clGetDeviceIDs(plat, CL_DEVICE_TYPE_ALL, 1, &dev, nullptr);
    cl_context c = clCreateContext(nullptr, 1, &dev, nullptr, nullptr, &err);
    cl_command_queue q = clCreateCommandQueue(c, dev, 0, &err);
    cl_mem mem = clCreateFromGLBuffer(c, CL_MEM_READ_WRITE, vbo, &err);
    cl_int e1 = err;
    const char* srcs[1] = {kSrc};
    cl_program prog = clCreateProgramWithSource(c, 1, srcs, nullptr, &err);
    cl_int e2 = err;
    cl_int bs = clBuildProgram(prog, 0, nullptr, nullptr, nullptr, nullptr);
    cl_kernel k = clCreateKernel(prog, "wave", &err);
    cl_int e3 = err;
    cl_int a0 = clSetKernelArg(k, 0, sizeof(cl_mem), &mem);
    int nn = n;
    cl_int a2 = clSetKernelArg(k, 2, sizeof(int), &nn);
    cl_int bad = e1 | e2 | bs | e3 | a0 | a2 | r0 | r1;
    if (bad != 0) {
        std::printf("interop FAILED (code %d)\n", (int)bad);
        return 1;
    }
    uint64_t gsize = (uint64_t)n * 3;   // NDRange 用 uint64_t（見 opencl_min.h 的 ABI 註解）

    float t = 0.0f;
    long frames = 0;
    bool running = true;
    while (running) {
        SDL_Event ev;
        while (SDL_PollEvent(&ev)) {
            if (ev.type == SDL_QUIT) { running = false; break; }
            if (ev.type == SDL_KEYDOWN && sdl_event_scancode(&ev) == 41) { running = false; break; }   // 41 = Esc
        }
        if (!running) break;

        // 每幀：Acquire → 核心寫位置 → Release（標準寫法）
        clSetKernelArg(k, 1, sizeof(float), &t);
        clEnqueueAcquireGLObjects(q, 1, &mem, 0, nullptr, nullptr);
        clEnqueueNDRangeKernel(q, k, 1, nullptr, &gsize, nullptr, 0, nullptr, nullptr);
        clEnqueueReleaseGLObjects(q, 1, &mem, 0, nullptr, nullptr);
        clFinish(q);
        t += 0.0327f;

        // 標準 OpenGL：用共享的緩衝區畫點（加法混合的發光點）
        glClearColor(0.02f, 0.03f, 0.06f, 1.0f);
        glClear(GL_COLOR_BUFFER_BIT);
        glEnable(GL_BLEND);
        glBlendFunc(GL_SRC_ALPHA, GL_ONE);
        glPointSize(6.0f);
        glColor3f(0.4f, 0.7f, 1.0f);
        glBindBuffer(GL_ARRAY_BUFFER, vbo);
        glEnableClientState(GL_VERTEX_ARRAY);
        glVertexPointer(3, GL_FLOAT, 0, nullptr);   // 3 個 GL_FLOAT，緊密排列，從緩衝區開頭
        glDrawArrays(GL_POINTS, 0, n);
        SDL_GL_SwapWindow(win);
        SDL_Delay(16);

        frames++;
        if (maxFrames > 0 && frames >= maxFrames) break;
    }

    // 驗證用：把共享緩衝區讀回主機算總和（標準的 clEnqueueReadBuffer，結束時只做一次）
    float* host = (float*)std::malloc(bytes);
    clEnqueueReadBuffer(q, mem, 1, 0, bytes, host, 0, nullptr, nullptr);
    double total = 0.0;
    for (int i = 0; i < n * 3; i++) total += (double)host[i];
    std::printf("interop OK frames=%ld n=%d checksum=%.3f\n", frames, n, total);
    std::free(host);

    clReleaseMemObject(mem);
    clReleaseKernel(k); clReleaseProgram(prog);
    clReleaseCommandQueue(q); clReleaseContext(c);
    SDL_GL_DeleteContext(ctx);
    SDL_DestroyWindow(win);
    SDL_Quit();
    return 0;
}
