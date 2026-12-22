; cube_kir.ll -- KIR 對等版：同一 OpenCL 核心刻意寫在 KIR 子集內（一維 NDRange、float 只寫 buffer、純量參數、無 __local/barrier），
; 經既有入口 OpenCL 前端 -> KIR -> WebGPU/WebGL2（或 JS 後備）派送；KIR 沒有獨立的 llc API，不要 invent。
; fa_cl_backend() 是框架專屬查詢（0 未派送/1 WebGL2-KIR/2 JS 墊片/3 WebGPU-KIR），結束時印出實際後端；真機器 libOpenCL 無此函式。後端層級：核心不是 wasm CPU；Electron 真宿主走 WebGPU(3)/WebGL2(1)/JS 墊片(2)，node 無掛鉤為 JS 墊片(2)；注意 node 測試若自行注入 kirRun=runJs，llvm_host 仍標 code=1，那是 harness 誤標、不是 WebGL2 真 GPU。
; 同場景 640x480 逐像素棋盤貼圖+凹凸光照，離屏 buffer，每幀 enqueue+clFinish，最後讀回 checksum。用法：lli cube_kir.ll [frames=120]。目標 0.022s/幀（約 45fps，22ms/幀）；PERF 行印實測，不宣稱達成。

declare i32 @printf(ptr, ...)
declare i32 @atoi(ptr)
declare i32 @SDL_Init(i32)
declare void @SDL_Quit()
declare i32 @SDL_GetTicks()
declare double @sin(double)
declare double @cos(double)
declare double @floor(double)
declare i32 @clGetPlatformIDs(i32, ptr, ptr)
declare i32 @clGetDeviceIDs(ptr, i64, i32, ptr, ptr)
declare ptr @clCreateContext(ptr, i32, ptr, ptr, ptr, ptr)
declare ptr @clCreateCommandQueue(ptr, ptr, i64, ptr)
declare ptr @clCreateProgramWithSource(ptr, i32, ptr, ptr, ptr)
declare i32 @clBuildProgram(ptr, i32, ptr, ptr, ptr, ptr)
declare ptr @clCreateKernel(ptr, ptr, ptr)
declare ptr @clCreateBuffer(ptr, i64, i64, ptr, ptr)
declare i32 @clSetKernelArg(ptr, i32, i64, ptr)
declare i32 @clEnqueueNDRangeKernel(ptr, ptr, i32, ptr, ptr, ptr, i32, ptr, ptr)
declare i32 @clEnqueueReadBuffer(ptr, ptr, i32, i64, i64, ptr, i32, ptr, ptr)
declare i32 @clFinish(ptr)
declare ptr @malloc(i32)
declare i32 @fa_cl_backend()

@.s1 = private constant [46 x i8] c"RESULT cube_kir pass=0 fail=1 build_error=%d\0A\00"
@.s2 = private constant [5 x i8] c"cube\00"
@.s3 = private constant [71 x i8] c"BACKEND cube_kir code=%d (0=none 1=webgl2-kir 2=js-shim 3=webgpu-kir)\0A\00"
@.s4 = private constant [70 x i8] c"PERF cube_kir frames=%d ms=%d fps=%.2f ms_per_frame=%.3f res=640x480\0A\00"
@.s5 = private constant [43 x i8] c"RESULT cube_kir pass=1 fail=0 checksum=%d\0A\00"
@cl_src = private constant [1166 x i8] c"__kernel void cube(__global float* out, float ca, float sa, int n) {\0A\20\20int i = get_global_id(0);\0A\20\20int py = i / 640;\0A\20\20int px = i - py * 640;\0A\20\20float x = ((px + 0.5f) / 320.0f - 1.0f) * 1.3333f;\0A\20\20float y = 1.0f - (py + 0.5f) / 240.0f;\0A\20\20float u = x * ca - y * sa;\0A\20\20float v = x * sa + y * ca;\0A\20\20float au = u < 0.0f ? -u : u;\0A\20\20float av = v < 0.0f ? -v : v;\0A\20\20float edge = au > av ? au : av;\0A\20\20float fu = u * 4.0f + 4.0f;\0A\20\20float fv = v * 4.0f + 4.0f;\0A\20\20float psumf = floor(fu) + floor(fv);\0A\20\20int psum = (int)(psumf);\0A\20\20int parity = psum - (psum / 2) * 2;\0A\20\20float du = fu - floor(fu);\0A\20\20float dv = fv - floor(fv);\0A\20\20float bu = 1.0f - (du < 0.5f ? 0.5f - du : du - 0.5f) * 2.0f;\0A\20\20float bv = 1.0f - (dv < 0.5f ? 0.5f - dv : dv - 0.5f) * 2.0f;\0A\20\20float bump = 0.68f + 0.32f * bu * bv;\0A\20\20float light = 0.62f + 0.38f * (u * 0.5f + 0.5f);\0A\20\20float br = parity == 0 ? 0.92f : 0.16f;\0A\20\20float bg = parity == 0 ? 0.36f : 0.48f;\0A\20\20float bb = parity == 0 ? 0.16f : 0.94f;\0A\20\20float r = edge < 0.72f ? br * bump * light : 0.05f;\0A\20\20float g = edge < 0.72f ? bg * bump * light : 0.07f;\0A\20\20float b = edge < 0.72f ? bb * bump * light : 0.14f;\0A\20\20out[i] = r * 65536.0f + g * 256.0f + b;\0A}\0A\00"

define i32 @main(i32 %argc, ptr %argv) {
entry:
  %a1 = alloca i32
  %a2 = alloca ptr
  %a3 = alloca ptr
  %a4 = alloca i32
  %a5 = alloca ptr
  %a6 = alloca ptr
  %a7 = alloca float
  %a8 = alloca float
  %a9 = alloca i32
  %a10 = alloca [2 x i64]
  %a11 = alloca i32
  %a12 = alloca i32
  %a13 = alloca i32
  store i32 120, ptr %a1
  %t1 = icmp sgt i32 %argc, 1
  br i1 %t1, label %then1, label %endif2
then1:
  %t2 = getelementptr ptr, ptr %argv, i32 1
  %t3 = load ptr, ptr %t2
  %t4 = call i32 @atoi(ptr %t3)
  %t5 = icmp sgt i32 %t4, 0
  br i1 %t5, label %then3, label %endif4
then3:
  store i32 %t4, ptr %a1
  br label %endif4
endif4:
  br label %endif2
endif2:
  %t6 = call i32 @SDL_Init(i32 1)
  store float 0x3FF0000000000000, ptr %a7
  store float 0x0000000000000000, ptr %a8
  store i32 307200, ptr %a9
  %t7 = call i32 @clGetPlatformIDs(i32 1, ptr %a2, ptr null)
  %t8 = load ptr, ptr %a2
  %t9 = call i32 @clGetDeviceIDs(ptr %t8, i64 4, i32 1, ptr %a3, ptr null)
  %t10 = icmp ne i32 %t9, 0
  br i1 %t10, label %then5, label %endif6
then5:
  %t11 = call i32 @clGetDeviceIDs(ptr %t8, i64 2, i32 1, ptr %a3, ptr null)
  br label %endif6
endif6:
  %t12 = call ptr @clCreateContext(ptr null, i32 1, ptr %a3, ptr null, ptr null, ptr %a4)
  %t13 = load ptr, ptr %a3
  %t14 = call ptr @clCreateCommandQueue(ptr %t12, ptr %t13, i64 0, ptr %a4)
  store ptr @cl_src, ptr %a5
  %t15 = call ptr @clCreateProgramWithSource(ptr %t12, i32 1, ptr %a5, ptr null, ptr %a4)
  %t16 = call i32 @clBuildProgram(ptr %t15, i32 1, ptr %a3, ptr null, ptr null, ptr null)
  %t17 = icmp ne i32 %t16, 0
  br i1 %t17, label %then7, label %endif8
then7:
  %t18 = call i32 (ptr, ...) @printf(ptr @.s1, i32 %t16)
  ret i32 1
endif8:
  %t19 = call ptr @clCreateKernel(ptr %t15, ptr @.s2, ptr %a4)
  %t20 = call ptr @clCreateBuffer(ptr %t12, i64 2, i64 1228800, ptr null, ptr %a4)
  store ptr %t20, ptr %a6
  %t21 = call ptr @malloc(i32 1228800)
  store i32 0, ptr %a11
  store i32 0, ptr %a12
  %t22 = getelementptr i64, ptr %a10, i32 0
  store i64 307200, ptr %t22
  %t23 = getelementptr i64, ptr %a10, i32 1
  store i64 1, ptr %t23
  %t24 = call i32 @SDL_GetTicks()
  %t25 = load i32, ptr %a1
  store i32 0, ptr %a11
  br label %lc9
lc9:
  %t26 = load i32, ptr %a11
  %t27 = icmp slt i32 %t26, %t25
  br i1 %t27, label %lb10, label %le11
lb10:
  %t28 = load i32, ptr %a11
  %t29 = sitofp i32 %t28 to double
  %t30 = fmul double %t29, 0x3F9EB851EB851EB8
  %t31 = call double @cos(double %t30)
  %t32 = fptrunc double %t31 to float
  %t33 = call double @sin(double %t30)
  %t34 = fptrunc double %t33 to float
  store float %t32, ptr %a7
  store float %t34, ptr %a8
  %t35 = call i32 @clSetKernelArg(ptr %t19, i32 0, i64 8, ptr %a6)
  %t36 = call i32 @clSetKernelArg(ptr %t19, i32 1, i64 4, ptr %a7)
  %t37 = call i32 @clSetKernelArg(ptr %t19, i32 2, i64 4, ptr %a8)
  %t38 = call i32 @clSetKernelArg(ptr %t19, i32 3, i64 4, ptr %a9)
  %t39 = call i32 @clEnqueueNDRangeKernel(ptr %t14, ptr %t19, i32 1, ptr null, ptr %a10, ptr null, i32 0, ptr null, ptr null)
  %t40 = call i32 @clFinish(ptr %t14)
  %t41 = load i32, ptr %a11
  %t42 = add i32 %t41, 1
  store i32 %t42, ptr %a11
  br label %lc9
le11:
  %t43 = call i32 @clEnqueueReadBuffer(ptr %t14, ptr %t20, i32 1, i64 0, i64 1228800, ptr %t21, i32 0, ptr null, ptr null)
  %t44 = call i32 @clFinish(ptr %t14)
  %t45 = getelementptr float, ptr %t21, i32 153920
  %t46 = load float, ptr %t45
  %t47 = getelementptr float, ptr %t21, i32 64100
  %t48 = load float, ptr %t47
  %t49 = fadd float %t46, %t48
  %t50 = fptosi float %t49 to i32
  store i32 %t50, ptr %a12
  %t51 = call i32 @fa_cl_backend()
  %t52 = call i32 (ptr, ...) @printf(ptr @.s3, i32 %t51)
  %t53 = load i32, ptr %a12
  %t54 = call i32 @SDL_GetTicks()
  %t55 = sub i32 %t54, %t24
  store i32 0, ptr %a13
  store i32 %t55, ptr %a13
  %t56 = load i32, ptr %a13
  %t57 = icmp slt i32 %t56, 1
  br i1 %t57, label %then12, label %endif13
then12:
  store i32 1, ptr %a13
  br label %endif13
endif13:
  %t58 = load i32, ptr %a13
  %t59 = sitofp i32 %t58 to double
  %t60 = load i32, ptr %a1
  %t61 = sitofp i32 %t60 to double
  %t62 = fmul double %t61, 0x408F400000000000
  %t63 = fdiv double %t62, %t59
  %t64 = fdiv double %t59, %t61
  %t65 = load i32, ptr %a1
  %t66 = load i32, ptr %a13
  %t67 = call i32 (ptr, ...) @printf(ptr @.s4, i32 %t65, i32 %t66, double %t63, double %t64)
  %t68 = call i32 (ptr, ...) @printf(ptr @.s5, i32 %t53)
  call void @SDL_Quit()
  ret i32 0
}
