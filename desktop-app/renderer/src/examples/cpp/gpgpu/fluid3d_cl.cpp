// 3D SPH 流體的 OpenCL 版（對應 llc/gpgpu/fluid3d_cl.ll）：密度與力用 OpenCL 核心（float32），開機預設 GPU；
// 不可用就退回 CPU 並在覆蓋層寫出原因，右上角的 CPU／GPU 按鈕可切換。用法同 fluid3d。
#define FLUID_WITH_CL 1
#include "../common/fluid3d_core.h"
