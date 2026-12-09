// 3D N-body 的 OpenCL 版（對應 llc/gpgpu/nbody3d_cl.ll）：兩兩引力的加總在 OpenCL 核心上算（每個粒子一個工作項目），
// 積分與叢集中心仍在主機。開機時預設 GPU（OpenCL）；不可用就退回 CPU，覆蓋層會寫出原因。CPU／GPU 按鈕可切換。
// 用法同 nbody3d。
#define NBODY_WITH_CL 1
#include "../common/nbody3d_core.h"
