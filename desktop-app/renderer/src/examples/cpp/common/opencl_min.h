// 最小的 OpenCL 宣告（不需要 CL 標頭）。只包含 llvm_host.js 實作的函式與常數。
// ABI 注意：llvm_host.js 把 NDRange 的 offset／global／local 當成 8 位元組（LP64 的 size_t）讀，
// 所以這三個陣列在 wasm32 裡要用 uint64_t（不能用 size_t，size_t 在 wasm32 是 4 位元組，會讀到錯的數字）。
#ifndef FA_OPENCL_MIN_H
#define FA_OPENCL_MIN_H
#include <cstddef>
#include <cstdint>

typedef struct _cl_platform_id* cl_platform_id;
typedef struct _cl_device_id* cl_device_id;
typedef struct _cl_context* cl_context;
typedef struct _cl_command_queue* cl_command_queue;
typedef struct _cl_mem* cl_mem;
typedef struct _cl_program* cl_program;
typedef struct _cl_kernel* cl_kernel;
typedef struct _cl_event* cl_event;
typedef int32_t cl_int;
typedef uint32_t cl_uint;
typedef uint64_t cl_ulong;
typedef uint64_t cl_bitfield;

#define CL_SUCCESS 0
#define CL_DEVICE_TYPE_ALL 0xFFFFFFFFull
#define CL_MEM_READ_WRITE (1u << 0)
#define CL_MEM_WRITE_ONLY (1u << 1)
#define CL_MEM_READ_ONLY (1u << 2)
#define CL_MEM_COPY_HOST_PTR (1u << 5)

extern "C" {
cl_int clGetPlatformIDs(cl_uint num, cl_platform_id* platforms, cl_uint* count);
cl_int clGetDeviceIDs(cl_platform_id p, cl_bitfield type, cl_uint num, cl_device_id* devices, cl_uint* count);
cl_context clCreateContext(const void* props, cl_uint n, const cl_device_id* devs, void* notify, void* ud, cl_int* err);
cl_command_queue clCreateCommandQueue(cl_context c, cl_device_id d, cl_bitfield props, cl_int* err);
cl_program clCreateProgramWithSource(cl_context c, cl_uint count, const char** strings, const size_t* lengths, cl_int* err);
cl_int clBuildProgram(cl_program p, cl_uint n, const cl_device_id* devs, const char* opts, void* notify, void* ud);
cl_program clCreateProgramWithIL(cl_context c, const void* il, size_t length, cl_int* err);
cl_kernel clCreateKernel(cl_program p, const char* name, cl_int* err);
cl_mem clCreateBuffer(cl_context c, cl_bitfield flags, size_t size, void* host, cl_int* err);
cl_int clSetKernelArg(cl_kernel k, cl_uint idx, size_t size, const void* value);
cl_int clEnqueueNDRangeKernel(cl_command_queue q, cl_kernel k, cl_uint dims, const uint64_t* offset, const uint64_t* global, const uint64_t* local, cl_uint nwait, const cl_event* wait, cl_event* ev);
cl_int clEnqueueReadBuffer(cl_command_queue q, cl_mem m, cl_uint blocking, size_t off, size_t size, void* ptr, cl_uint nwait, const cl_event* wait, cl_event* ev);
cl_int clFinish(cl_command_queue q);
cl_int clEnqueueWriteBuffer(cl_command_queue q, cl_mem m, cl_uint blocking, size_t off, size_t size, const void* ptr, cl_uint nwait, const cl_event* wait, cl_event* ev);
cl_mem clCreateFromGLBuffer(cl_context c, cl_bitfield flags, uint32_t glbuf, cl_int* err);
cl_int clEnqueueAcquireGLObjects(cl_command_queue q, cl_uint n, const cl_mem* mems, cl_uint nwait, const cl_event* wait, cl_event* ev);
cl_int clEnqueueReleaseGLObjects(cl_command_queue q, cl_uint n, const cl_mem* mems, cl_uint nwait, const cl_event* wait, cl_event* ev);
cl_int clReleaseKernel(cl_kernel k);
cl_int clReleaseProgram(cl_program p);
cl_int clReleaseMemObject(cl_mem m);
cl_int clReleaseCommandQueue(cl_command_queue q);
cl_int clReleaseContext(cl_context c);
}
#endif
