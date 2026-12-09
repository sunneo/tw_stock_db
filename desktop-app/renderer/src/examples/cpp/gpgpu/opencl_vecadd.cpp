// OpenCL 向量加法（C++ 版，對應 llc/gpgpu/opencl_vecadd.ll）。
// 執行時編譯 OpenCL C 核心字串、建立 buffer、NDRange、讀回驗證。
// 用法：opencl_vecadd [N=1024]。成功印 "vadd OK, n=N c=…"，不符印 "vadd MISMATCH at i: …" 並以 1 結束。
#include <cstdio>
#include <cstdlib>
#include "../common/opencl_min.h"

static const char* kSrc =
    "__kernel void vadd(__global const float*a,__global const float*b,__global float*c,int n){"
    "int i=get_global_id(0);if(i<n)c[i]=a[i]+b[i];}";

#define CHECK(err, where)                                                        \
    do {                                                                         \
        if ((err) != CL_SUCCESS) {                                               \
            std::printf("OpenCL error %d at %s\n", (int)(err), (where));         \
            return 1;                                                            \
        }                                                                        \
    } while (0)

int main(int argc, char** argv) {
    int n = argc >= 2 ? std::atoi(argv[1]) : 1024;
    if (n <= 0) n = 1024;

    float* a = (float*)std::malloc(sizeof(float) * n);
    float* b = (float*)std::malloc(sizeof(float) * n);
    float* c = (float*)std::malloc(sizeof(float) * n);
    for (int i = 0; i < n; i++) { a[i] = i * 0.5f; b[i] = i * 0.25f; c[i] = 0.0f; }

    cl_int err = CL_SUCCESS;
    cl_platform_id plat = nullptr;
    cl_uint nplat = 0;
    err = clGetPlatformIDs(1, &plat, &nplat);
    CHECK(err, "clGetPlatformIDs");
    cl_device_id dev = nullptr;
    cl_uint ndev = 0;
    err = clGetDeviceIDs(plat, CL_DEVICE_TYPE_ALL, 1, &dev, &ndev);
    CHECK(err, "clGetDeviceIDs");
    cl_context ctx = clCreateContext(nullptr, 1, &dev, nullptr, nullptr, &err);
    CHECK(err, "clCreateContext");
    cl_command_queue q = clCreateCommandQueue(ctx, dev, 0, &err);
    CHECK(err, "clCreateCommandQueue");

    const char* srcs[1] = {kSrc};
    cl_program prog = clCreateProgramWithSource(ctx, 1, srcs, nullptr, &err);
    CHECK(err, "clCreateProgramWithSource");
    err = clBuildProgram(prog, 1, &dev, nullptr, nullptr, nullptr);
    CHECK(err, "clBuildProgram");
    cl_kernel k = clCreateKernel(prog, "vadd", &err);
    CHECK(err, "clCreateKernel");

    size_t bytes = sizeof(float) * (size_t)n;
    cl_mem ma = clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, bytes, a, &err);
    CHECK(err, "clCreateBuffer a");
    cl_mem mb = clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, bytes, b, &err);
    CHECK(err, "clCreateBuffer b");
    cl_mem mc = clCreateBuffer(ctx, CL_MEM_WRITE_ONLY, bytes, nullptr, &err);
    CHECK(err, "clCreateBuffer c");

    err = clSetKernelArg(k, 0, sizeof(cl_mem), &ma);
    CHECK(err, "arg0");
    err = clSetKernelArg(k, 1, sizeof(cl_mem), &mb);
    CHECK(err, "arg1");
    err = clSetKernelArg(k, 2, sizeof(cl_mem), &mc);
    CHECK(err, "arg2");
    int nn = n;
    err = clSetKernelArg(k, 3, sizeof(int), &nn);
    CHECK(err, "arg3");

    uint64_t global = (uint64_t)n;   // NDRange 用 uint64_t（見 opencl_min.h 的 ABI 註解）
    err = clEnqueueNDRangeKernel(q, k, 1, nullptr, &global, nullptr, 0, nullptr, nullptr);
    CHECK(err, "clEnqueueNDRangeKernel");
    err = clEnqueueReadBuffer(q, mc, 1, 0, bytes, c, 0, nullptr, nullptr);
    CHECK(err, "clEnqueueReadBuffer");
    err = clFinish(q);
    CHECK(err, "clFinish");

    int bad = -1;
    for (int i = 0; i < n; i++) {
        float want = a[i] + b[i];
        if (c[i] != want) { bad = i; break; }
    }
    if (bad >= 0) {
        std::printf("vadd MISMATCH at %d: %f\n", bad, (double)c[bad]);
        return 1;
    }
    std::printf("vadd OK, n=%d c=%f\n", n, (double)c[n - 1]);

    clReleaseMemObject(ma); clReleaseMemObject(mb); clReleaseMemObject(mc);
    clReleaseKernel(k); clReleaseProgram(prog);
    clReleaseCommandQueue(q); clReleaseContext(ctx);
    std::free(a); std::free(b); std::free(c);
    return 0;
}
