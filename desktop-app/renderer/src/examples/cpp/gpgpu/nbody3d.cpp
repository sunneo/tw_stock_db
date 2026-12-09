// 3D N-body 重力模擬（C++ 版，對應 llc/gpgpu/nbody3d.ll；參考 examples/python/gpgpu/nbody3d.py）。
// 實作在 ../common/nbody3d_core.h；這個檔案是 CPU 版（兩兩引力在 wasm 上算）。
// 用法：nbody3d [N=3072] [LOOP=2000] [frames=0（0＝不結束）]
#include "../common/nbody3d_core.h"
