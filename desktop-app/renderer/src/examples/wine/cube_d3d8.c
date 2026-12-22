/* 旋轉材質立方體：Direct3D 8（流程與 9 版相同，只有虛擬表格號與呈現參數不同）。 */
#define CUBE_D3D8
#define API "DIRECT3D 8"
#define DLL "d3d8.dll"
#define ENTRY "Direct3DCreate8"
#define SDK 220
#define I_CREATEDEVICE 15
#define I_PRESENT 15
#define I_CREATETEX 20
#define I_BEGIN 34
#define I_END 35
#define I_CLEAR 36
#define I_XFORM 37
#define I_RS 50
#define I_SETTEX 61
#define I_TSS 63
#define I_DRAWUP 72
#define I_FVF 76
#define I_LOCK 16
#define I_UNLOCK 17
#define WORLD 256
#include "cube_d3d9.c"
