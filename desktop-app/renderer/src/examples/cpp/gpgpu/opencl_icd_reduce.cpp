// OpenCL 局部記憶體歸約（C++ 版，對應 llc/gpgpu/opencl_icd_reduce.ll）。
// 核心用 __local 與 barrier 做樹狀歸約：4 個工作群各 64 個 float，主機再加總。
// 需要 ICD 模式（build.sh 會在 .ll 第一行加 "; fa-opencl: icd"）。
// 成功印 "red OK sum=%.1f"，不符印 "red MISMATCH sum=%.1f err=%d"。
#include <cstdio>
#include "../common/opencl_min.h"

static const char* kSrc =
    "__kernel void red(__global const float* x, __global float* out, __local float* t) { "
    "int l = get_local_id(0); t[l] = x[get_global_id(0)]; barrier(CLK_LOCAL_MEM_FENCE); "
    "for (int s = 32; s > 0; s >>= 1) { if (l < s) t[l] += t[l + s]; barrier(CLK_LOCAL_MEM_FENCE); } "
    "if (l == 0) out[get_group_id(0)] = t[0]; }";

// 匯出這個符號：終端機執行編出的 wasm 時啟用 OpenCL ICD 載入器
extern "C" __attribute__((export_name("fa_opencl_icd"), used)) void fa_opencl_icd(void) {}

static const int kGroups = 4, kLocal = 64, kN = kGroups * kLocal;

int main() {
    float x[kN], out[kGroups];
    for (int i = 0; i < kN; i++) x[i] = (float)i;
    for (int g = 0; g < kGroups; g++) out[g] = 0.0f;

    cl_int err = CL_SUCCESS;
    cl_platform_id plat = nullptr; cl_device_id dev = nullptr; cl_uint np = 0, nd = 0;
    if (clGetPlatformIDs(1, &plat, &np) != CL_SUCCESS) return 1;
    if (clGetDeviceIDs(plat, CL_DEVICE_TYPE_ALL, 1, &dev, &nd) != CL_SUCCESS) return 1;
    cl_context ctx = clCreateContext(nullptr, 1, &dev, nullptr, nullptr, &err);
    cl_command_queue q = clCreateCommandQueue(ctx, dev, 0, &err);
    const char* srcs[1] = {kSrc};
    cl_program prog = clCreateProgramWithSource(ctx, 1, srcs, nullptr, &err);
    if (clBuildProgram(prog, 1, &dev, nullptr, nullptr, nullptr) != CL_SUCCESS) { std::printf("build failed\n"); return 1; }
    cl_kernel k = clCreateKernel(prog, "red", &err);

    cl_mem mx = clCreateBuffer(ctx, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, sizeof(x), x, &err);
    cl_mem mo = clCreateBuffer(ctx, CL_MEM_WRITE_ONLY, sizeof(out), nullptr, &err);
    clSetKernelArg(k, 0, sizeof(cl_mem), &mx);
    clSetKernelArg(k, 1, sizeof(cl_mem), &mo);
    clSetKernelArg(k, 2, sizeof(float) * kLocal, nullptr);   // __local 參數：只給大小

    uint64_t global = kN, local = kLocal;   // NDRange 用 uint64_t（llvm_host 以 8 位元組讀）
    err = clEnqueueNDRangeKernel(q, k, 1, nullptr, &global, &local, 0, nullptr, nullptr);
    if (err != CL_SUCCESS) { std::printf("red MISMATCH sum=%.1f err=%d\n", 0.0, (int)err); return 1; }
    clEnqueueReadBuffer(q, mo, 1, 0, sizeof(out), out, 0, nullptr, nullptr);
    clFinish(q);

    double total = 0.0;
    int bad = 0;
    for (int g = 0; g < kGroups; g++) {
        double want = 0.0;
        for (int j = 0; j < kLocal; j++) want += x[g * kLocal + j];
        total += out[g];
        if ((double)out[g] != want) bad++;
    }
    if (bad) { std::printf("red MISMATCH sum=%.1f err=%d\n", total, bad); return 1; }
    std::printf("red OK sum=%.1f\n", total);
    return 0;
}
