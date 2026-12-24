; scene3d_overlay2d.ll -- examples/wine/patterns/scene3d_overlay2d.exe 的對照組（由 _gen/_gen_scene.py 產生，不要手改）。
; 用法：lli scene3d_overlay2d.ll [格數=60] [noread] [cpu=500]。畫面只留在記憶體。

declare i32 @atoi(ptr)
declare i32 @SDL_GetTicks()
declare ptr @malloc(i32)
declare i32 @printf(ptr, ...)

@.s1 = private constant [135 x i8] c"PERF scene3d_overlay2d frames=%d readback=%d warm_ms=%d steady_ms=%d ms_per_frame=%.3f cpu_ms_per_frame=%.4f raster=llvm backend=wasm\0A\00"
@.s2 = private constant [56 x i8] c"RESULT scene3d_overlay2d pass=%d fail=%d checksum=%08x\0A\00"
@tex = private constant [256 x i32] [i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609]
@tile = private constant [1024 x i32] [i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519, i32 63519, i32 63519, i32 65535, i32 65535, i32 65535, i32 63519, i32 63519, i32 63519]
@quv = private constant [12 x i32] [i32 0, i32 0, i32 1, i32 0, i32 1, i32 1, i32 0, i32 0, i32 1, i32 1, i32 0, i32 1]
@cx = global [100 x double] zeroinitializer
@cy = global [100 x double] zeroinitializer
@cz = global [100 x double] zeroinitializer
@cs = global [100 x double] zeroinitializer
@sn = global [100 x double] zeroinitializer
@vf = global [2400 x float] zeroinitializer
@readback = global i32 1
@fb = global ptr null

define void @reset() {
entry:
  %a1 = alloca i32
  store i32 0, ptr %a1
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t1 = load i32, ptr %a1
  %t2 = icmp slt i32 %t1, 100
  br i1 %t2, label %lb2, label %le3
lb2:
  %t3 = load i32, ptr %a1
  %t4 = srem i32 %t3, 10
  %t5 = sitofp i32 %t4 to double
  %t6 = fmul double %t5, 0x404E000000000000
  %t7 = fsub double %t6, 0x4070E00000000000
  %t8 = getelementptr double, ptr @cx, i32 %t3
  store double %t7, ptr %t8
  %t9 = sdiv i32 %t3, 10
  %t10 = sitofp i32 %t9 to double
  %t11 = fmul double %t10, 0x4044000000000000
  %t12 = fsub double %t11, 0x4069000000000000
  %t13 = getelementptr double, ptr @cy, i32 %t3
  store double %t12, ptr %t13
  %t14 = mul i32 %t3, 37
  %t15 = srem i32 %t14, 100
  %t16 = sitofp i32 %t15 to double
  %t17 = fdiv double %t16, 0x4059000000000000
  %t18 = fadd double %t17, 0x3FF0000000000000
  %t19 = getelementptr double, ptr @cz, i32 %t3
  store double %t18, ptr %t19
  %t20 = getelementptr double, ptr @cs, i32 %t3
  store double 0x3FF0000000000000, ptr %t20
  %t21 = getelementptr double, ptr @sn, i32 %t3
  store double 0x0000000000000000, ptr %t21
  %t22 = load i32, ptr %a1
  %t23 = add i32 %t22, 1
  store i32 %t23, ptr %a1
  br label %lc1
le3:
  ret void
}

define i32 @update(i32 %h) {
entry:
  %a1 = alloca i32
  %a2 = alloca i32
  %a3 = alloca i32
  store i32 %h, ptr %a1
  store i32 0, ptr %a2
  store i32 0, ptr %a3
  store i32 0, ptr %a2
  br label %lc1
lc1:
  %t1 = load i32, ptr %a2
  %t2 = icmp slt i32 %t1, 100
  br i1 %t2, label %lb2, label %le3
lb2:
  %t3 = load i32, ptr %a2
  %t4 = getelementptr double, ptr @cs, i32 %t3
  %t5 = load double, ptr %t4
  %t6 = load i32, ptr %a2
  %t7 = getelementptr double, ptr @sn, i32 %t6
  %t8 = load double, ptr %t7
  %t9 = fmul double %t5, 0x3FEFFC505A355CF6
  %t10 = fmul double %t8, 0x3F9EB723F19667C6
  %t11 = fsub double %t9, %t10
  %t12 = fmul double %t8, 0x3FEFFC505A355CF6
  %t13 = fmul double %t5, 0x3F9EB723F19667C6
  %t14 = fadd double %t12, %t13
  %t15 = load i32, ptr %a2
  %t16 = getelementptr double, ptr @cs, i32 %t15
  store double %t11, ptr %t16
  %t17 = load i32, ptr %a2
  %t18 = getelementptr double, ptr @sn, i32 %t17
  store double %t14, ptr %t18
  store i32 0, ptr %a3
  br label %lc4
lc4:
  %t19 = load i32, ptr %a3
  %t20 = icmp slt i32 %t19, 6
  br i1 %t20, label %lb5, label %le6
lb5:
  %t21 = load i32, ptr %a3
  %t22 = mul i32 %t21, 2
  %t23 = getelementptr i32, ptr @quv, i32 %t22
  %t24 = load i32, ptr %t23
  %t25 = load i32, ptr %a3
  %t26 = mul i32 %t25, 2
  %t27 = add i32 %t26, 1
  %t28 = getelementptr i32, ptr @quv, i32 %t27
  %t29 = load i32, ptr %t28
  %t30 = mul i32 %t24, 48
  %t31 = sub i32 %t30, 24
  %t32 = sitofp i32 %t31 to double
  %t33 = mul i32 %t29, 48
  %t34 = sub i32 %t33, 24
  %t35 = sitofp i32 %t34 to double
  %t36 = load i32, ptr %a2
  %t37 = getelementptr double, ptr @cx, i32 %t36
  %t38 = load double, ptr %t37
  %t39 = fmul double %t32, %t11
  %t40 = fadd double %t38, %t39
  %t41 = fmul double %t35, %t14
  %t42 = fsub double %t40, %t41
  %t43 = load i32, ptr %a2
  %t44 = getelementptr double, ptr @cz, i32 %t43
  %t45 = load double, ptr %t44
  %t46 = fdiv double %t42, %t45
  %t47 = fadd double %t46, 0x4074000000000000
  %t48 = load i32, ptr %a2
  %t49 = getelementptr double, ptr @cy, i32 %t48
  %t50 = load double, ptr %t49
  %t51 = fmul double %t32, %t14
  %t52 = fadd double %t50, %t51
  %t53 = fmul double %t35, %t11
  %t54 = fadd double %t52, %t53
  %t55 = load i32, ptr %a2
  %t56 = getelementptr double, ptr @cz, i32 %t55
  %t57 = load double, ptr %t56
  %t58 = fdiv double %t54, %t57
  %t59 = fadd double %t58, 0x406E000000000000
  %t60 = load i32, ptr %a2
  %t61 = mul i32 %t60, 6
  %t62 = load i32, ptr %a3
  %t63 = add i32 %t61, %t62
  %t64 = mul i32 %t63, 4
  %t65 = fptrunc double %t47 to float
  %t66 = getelementptr float, ptr @vf, i32 %t64
  store float %t65, ptr %t66
  %t67 = fptrunc double %t59 to float
  %t68 = add i32 %t64, 1
  %t69 = getelementptr float, ptr @vf, i32 %t68
  store float %t67, ptr %t69
  %t70 = sitofp i32 %t24 to float
  %t71 = add i32 %t64, 2
  %t72 = getelementptr float, ptr @vf, i32 %t71
  store float %t70, ptr %t72
  %t73 = sitofp i32 %t29 to float
  %t74 = add i32 %t64, 3
  %t75 = getelementptr float, ptr @vf, i32 %t74
  store float %t73, ptr %t75
  %t76 = fmul double %t47, 0x4030000000000000
  %t77 = fptosi double %t76 to i32
  %t78 = fmul double %t59, 0x4030000000000000
  %t79 = fptosi double %t78 to i32
  %t80 = load i32, ptr %a1
  %t81 = xor i32 %t80, %t77
  %t82 = mul i32 %t81, 16777619
  store i32 %t82, ptr %a1
  %t83 = load i32, ptr %a1
  %t84 = xor i32 %t83, %t79
  %t85 = mul i32 %t84, 16777619
  store i32 %t85, ptr %a1
  %t86 = load i32, ptr %a3
  %t87 = add i32 %t86, 1
  store i32 %t87, ptr %a3
  br label %lc4
le6:
  %t88 = load i32, ptr %a2
  %t89 = add i32 %t88, 1
  store i32 %t89, ptr %a2
  br label %lc1
le3:
  %t90 = load i32, ptr %a1
  ret i32 %t90
}

define void @clear() {
entry:
  %a1 = alloca i32
  %t1 = load ptr, ptr @fb
  store i32 0, ptr %a1
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t2 = load i32, ptr %a1
  %t3 = icmp slt i32 %t2, 153600
  br i1 %t3, label %lb2, label %le3
lb2:
  %t4 = load i32, ptr %a1
  %t5 = getelementptr i32, ptr %t1, i32 %t4
  store i32 0, ptr %t5
  %t6 = load i32, ptr %a1
  %t7 = add i32 %t6, 1
  store i32 %t7, ptr %a1
  br label %lc1
le3:
  ret void
}

define void @raster() {
entry:
  %a1 = alloca i32
  %a2 = alloca i32
  %a3 = alloca i32
  %a4 = alloca i32
  %a5 = alloca i32
  %a6 = alloca i32
  %a7 = alloca i32
  %a8 = alloca float
  %a9 = alloca float
  %t1 = load ptr, ptr @fb
  store i32 0, ptr %a1
  store i32 0, ptr %a2
  store i32 0, ptr %a3
  store i32 0, ptr %a4
  store i32 0, ptr %a5
  store i32 0, ptr %a6
  store i32 0, ptr %a7
  store float 0x0000000000000000, ptr %a8
  store float 0x0000000000000000, ptr %a9
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t2 = load i32, ptr %a1
  %t3 = icmp slt i32 %t2, 600
  br i1 %t3, label %lb2, label %le3
lb2:
  %t4 = load i32, ptr %a1
  %t5 = mul i32 %t4, 4
  %t6 = getelementptr float, ptr @vf, i32 %t5
  %t7 = load float, ptr %t6
  %t8 = add i32 %t5, 1
  %t9 = getelementptr float, ptr @vf, i32 %t8
  %t10 = load float, ptr %t9
  %t11 = add i32 %t5, 4
  %t12 = getelementptr float, ptr @vf, i32 %t11
  %t13 = load float, ptr %t12
  %t14 = add i32 %t5, 5
  %t15 = getelementptr float, ptr @vf, i32 %t14
  %t16 = load float, ptr %t15
  %t17 = add i32 %t5, 8
  %t18 = getelementptr float, ptr @vf, i32 %t17
  %t19 = load float, ptr %t18
  %t20 = add i32 %t5, 9
  %t21 = getelementptr float, ptr @vf, i32 %t20
  %t22 = load float, ptr %t21
  %t23 = add i32 %t5, 2
  %t24 = getelementptr float, ptr @vf, i32 %t23
  %t25 = load float, ptr %t24
  %t26 = add i32 %t5, 3
  %t27 = getelementptr float, ptr @vf, i32 %t26
  %t28 = load float, ptr %t27
  %t29 = add i32 %t5, 6
  %t30 = getelementptr float, ptr @vf, i32 %t29
  %t31 = load float, ptr %t30
  %t32 = add i32 %t5, 7
  %t33 = getelementptr float, ptr @vf, i32 %t32
  %t34 = load float, ptr %t33
  %t35 = add i32 %t5, 10
  %t36 = getelementptr float, ptr @vf, i32 %t35
  %t37 = load float, ptr %t36
  %t38 = add i32 %t5, 11
  %t39 = getelementptr float, ptr @vf, i32 %t38
  %t40 = load float, ptr %t39
  %t41 = fsub float %t13, %t7
  %t42 = fsub float %t22, %t10
  %t43 = fmul float %t41, %t42
  %t44 = fsub float %t16, %t10
  %t45 = fsub float %t19, %t7
  %t46 = fmul float %t44, %t45
  %t47 = fsub float %t43, %t46
  %t48 = fcmp one float %t47, 0x0000000000000000
  br i1 %t48, label %then4, label %endif5
then4:
  %t49 = fcmp olt float %t7, %t13
  %t50 = select i1 %t49, float %t7, float %t13
  %t51 = fcmp olt float %t50, %t19
  %t52 = select i1 %t51, float %t50, float %t19
  %t53 = fptosi float %t52 to i32
  %t54 = icmp slt i32 %t53, 0
  %t55 = select i1 %t54, i32 0, i32 %t53
  %t56 = icmp sgt i32 %t55, 640
  %t57 = select i1 %t56, i32 640, i32 %t55
  store i32 %t57, ptr %a4
  %t58 = fcmp ogt float %t7, %t13
  %t59 = select i1 %t58, float %t7, float %t13
  %t60 = fcmp ogt float %t59, %t19
  %t61 = select i1 %t60, float %t59, float %t19
  %t62 = fptosi float %t61 to i32
  %t63 = add i32 %t62, 1
  %t64 = icmp slt i32 %t63, 0
  %t65 = select i1 %t64, i32 0, i32 %t63
  %t66 = icmp sgt i32 %t65, 640
  %t67 = select i1 %t66, i32 640, i32 %t65
  store i32 %t67, ptr %a5
  %t68 = fcmp olt float %t10, %t16
  %t69 = select i1 %t68, float %t10, float %t16
  %t70 = fcmp olt float %t69, %t22
  %t71 = select i1 %t70, float %t69, float %t22
  %t72 = fptosi float %t71 to i32
  %t73 = icmp slt i32 %t72, 0
  %t74 = select i1 %t73, i32 0, i32 %t72
  %t75 = icmp sgt i32 %t74, 480
  %t76 = select i1 %t75, i32 480, i32 %t74
  store i32 %t76, ptr %a6
  %t77 = fcmp ogt float %t10, %t16
  %t78 = select i1 %t77, float %t10, float %t16
  %t79 = fcmp ogt float %t78, %t22
  %t80 = select i1 %t79, float %t78, float %t22
  %t81 = fptosi float %t80 to i32
  %t82 = add i32 %t81, 1
  %t83 = icmp slt i32 %t82, 0
  %t84 = select i1 %t83, i32 0, i32 %t82
  %t85 = icmp sgt i32 %t84, 480
  %t86 = select i1 %t85, i32 480, i32 %t84
  store i32 %t86, ptr %a7
  %t87 = fdiv float 0x3FF0000000000000, %t47
  %t88 = fsub float %t16, %t22
  %t89 = fmul float %t88, %t87
  %t90 = fsub float %t22, %t10
  %t91 = fmul float %t90, %t87
  %t92 = load i32, ptr %a6
  %t93 = load i32, ptr %a7
  store i32 %t92, ptr %a3
  br label %lc6
lc6:
  %t94 = load i32, ptr %a3
  %t95 = icmp slt i32 %t94, %t93
  br i1 %t95, label %lb7, label %le8
lb7:
  %t96 = load i32, ptr %a3
  %t97 = sitofp i32 %t96 to float
  %t98 = fadd float %t97, 0x3FE0000000000000
  %t99 = load i32, ptr %a4
  %t100 = sitofp i32 %t99 to float
  %t101 = fadd float %t100, 0x3FE0000000000000
  %t102 = fsub float %t13, %t101
  %t103 = fsub float %t22, %t98
  %t104 = fmul float %t102, %t103
  %t105 = fsub float %t16, %t98
  %t106 = fsub float %t19, %t101
  %t107 = fmul float %t105, %t106
  %t108 = fsub float %t104, %t107
  %t109 = fmul float %t108, %t87
  store float %t109, ptr %a8
  %t110 = fsub float %t19, %t101
  %t111 = fsub float %t10, %t98
  %t112 = fmul float %t110, %t111
  %t113 = fsub float %t22, %t98
  %t114 = fsub float %t7, %t101
  %t115 = fmul float %t113, %t114
  %t116 = fsub float %t112, %t115
  %t117 = fmul float %t116, %t87
  store float %t117, ptr %a9
  %t118 = load i32, ptr %a3
  %t119 = mul i32 %t118, 640
  %t120 = load i32, ptr %a4
  %t121 = load i32, ptr %a5
  store i32 %t120, ptr %a2
  br label %lc9
lc9:
  %t122 = load i32, ptr %a2
  %t123 = icmp slt i32 %t122, %t121
  br i1 %t123, label %lb10, label %le11
lb10:
  %t124 = load float, ptr %a8
  %t125 = load float, ptr %a9
  %t126 = fsub float 0x3FF0000000000000, %t124
  %t127 = fsub float %t126, %t125
  %t128 = fcmp oge float %t124, 0x0000000000000000
  %t129 = fcmp oge float %t125, 0x0000000000000000
  %t130 = and i1 %t128, %t129
  %t131 = fcmp oge float %t127, 0x0000000000000000
  %t132 = and i1 %t130, %t131
  br i1 %t132, label %then12, label %endif13
then12:
  %t133 = fmul float %t124, %t25
  %t134 = fmul float %t125, %t31
  %t135 = fadd float %t133, %t134
  %t136 = fmul float %t127, %t37
  %t137 = fadd float %t135, %t136
  %t138 = fmul float %t124, %t28
  %t139 = fmul float %t125, %t34
  %t140 = fadd float %t138, %t139
  %t141 = fmul float %t127, %t40
  %t142 = fadd float %t140, %t141
  %t143 = fmul float %t142, 0x4030000000000000
  %t144 = fptosi float %t143 to i32
  %t145 = and i32 %t144, 15
  %t146 = shl i32 %t145, 4
  %t147 = fmul float %t137, 0x4030000000000000
  %t148 = fptosi float %t147 to i32
  %t149 = and i32 %t148, 15
  %t150 = or i32 %t146, %t149
  %t151 = getelementptr i32, ptr @tex, i32 %t150
  %t152 = load i32, ptr %t151
  %t153 = load i32, ptr %a2
  %t154 = add i32 %t119, %t153
  %t155 = trunc i32 %t152 to i16
  %t156 = getelementptr i16, ptr %t1, i32 %t154
  store i16 %t155, ptr %t156
  br label %endif13
endif13:
  %t157 = load float, ptr %a8
  %t158 = fadd float %t157, %t89
  store float %t158, ptr %a8
  %t159 = load float, ptr %a9
  %t160 = fadd float %t159, %t91
  store float %t160, ptr %a9
  %t161 = load i32, ptr %a2
  %t162 = add i32 %t161, 1
  store i32 %t162, ptr %a2
  br label %lc9
le11:
  %t163 = load i32, ptr %a3
  %t164 = add i32 %t163, 1
  store i32 %t164, ptr %a3
  br label %lc6
le8:
  br label %endif5
endif5:
  %t165 = load i32, ptr %a1
  %t166 = add i32 %t165, 3
  store i32 %t166, ptr %a1
  br label %lc1
le3:
  ret void
}

define void @overlay(i32 %frame) {
entry:
  %a1 = alloca i32
  %a2 = alloca i32
  %a3 = alloca i32
  %a4 = alloca i32
  %t1 = load ptr, ptr @fb
  store i32 0, ptr %a1
  store i32 0, ptr %a2
  store i32 0, ptr %a3
  store i32 0, ptr %a4
  %t2 = load i32, ptr @readback
  store i32 320, ptr %a2
  br label %lc1
lc1:
  %t3 = load i32, ptr %a2
  %t4 = icmp slt i32 %t3, 480
  br i1 %t4, label %lb2, label %le3
lb2:
  %t5 = load i32, ptr %a2
  %t6 = mul i32 %t5, 640
  %t7 = icmp ne i32 %t2, 0
  br i1 %t7, label %then4, label %endif5
then4:
  store i32 0, ptr %a1
  br label %lc6
lc6:
  %t8 = load i32, ptr %a1
  %t9 = icmp slt i32 %t8, 640
  br i1 %t9, label %lb7, label %le8
lb7:
  %t10 = load i32, ptr %a1
  %t11 = add i32 %t6, %t10
  %t12 = getelementptr i16, ptr %t1, i32 %t11
  %t13 = load i16, ptr %t12
  %t14 = zext i16 %t13 to i32
  %t15 = and i32 %t14, 63454
  %t16 = sdiv i32 %t15, 2
  %t17 = add i32 %t16, 15
  %t18 = trunc i32 %t17 to i16
  %t19 = getelementptr i16, ptr %t1, i32 %t11
  store i16 %t18, ptr %t19
  %t20 = load i32, ptr %a1
  %t21 = add i32 %t20, 1
  store i32 %t21, ptr %a1
  br label %lc6
le8:
  br label %endif5
endif5:
  %t22 = icmp eq i32 %t2, 0
  br i1 %t22, label %then9, label %endif10
then9:
  store i32 0, ptr %a1
  br label %lc11
lc11:
  %t23 = load i32, ptr %a1
  %t24 = icmp slt i32 %t23, 640
  br i1 %t24, label %lb12, label %le13
lb12:
  %t25 = load i32, ptr %a1
  %t26 = add i32 %t6, %t25
  %t27 = getelementptr i16, ptr %t1, i32 %t26
  store i16 31, ptr %t27
  %t28 = load i32, ptr %a1
  %t29 = add i32 %t28, 1
  store i32 %t29, ptr %a1
  br label %lc11
le13:
  br label %endif10
endif10:
  %t30 = load i32, ptr %a2
  %t31 = add i32 %t30, 1
  store i32 %t31, ptr %a2
  br label %lc1
le3:
  store i32 0, ptr %a3
  br label %lc14
lc14:
  %t32 = load i32, ptr %a3
  %t33 = icmp slt i32 %t32, 3
  br i1 %t33, label %lb15, label %le16
lb15:
  store i32 0, ptr %a4
  br label %lc17
lc17:
  %t34 = load i32, ptr %a4
  %t35 = icmp slt i32 %t34, 32
  br i1 %t35, label %lb18, label %le19
lb18:
  %t36 = load i32, ptr %a3
  %t37 = mul i32 %t36, 3
  %t38 = load i32, ptr %a4
  %t39 = add i32 %t38, %t37
  %t40 = sdiv i32 %frame, 8
  %t41 = add i32 %t39, %t40
  %t42 = and i32 %t41, 3
  %t43 = mul i32 %t42, 256
  store i32 0, ptr %a2
  br label %lc20
lc20:
  %t44 = load i32, ptr %a2
  %t45 = icmp slt i32 %t44, 16
  br i1 %t45, label %lb21, label %le22
lb21:
  %t46 = load i32, ptr %a3
  %t47 = mul i32 %t46, 22
  %t48 = add i32 %t47, 336
  %t49 = load i32, ptr %a2
  %t50 = add i32 %t48, %t49
  %t51 = mul i32 %t50, 640
  %t52 = load i32, ptr %a4
  %t53 = mul i32 %t52, 18
  %t54 = add i32 %t51, %t53
  %t55 = add i32 %t54, 16
  store i32 0, ptr %a1
  br label %lc23
lc23:
  %t56 = load i32, ptr %a1
  %t57 = icmp slt i32 %t56, 16
  br i1 %t57, label %lb24, label %le25
lb24:
  %t58 = load i32, ptr %a2
  %t59 = mul i32 %t58, 16
  %t60 = add i32 %t43, %t59
  %t61 = load i32, ptr %a1
  %t62 = add i32 %t60, %t61
  %t63 = getelementptr i32, ptr @tile, i32 %t62
  %t64 = load i32, ptr %t63
  %t65 = icmp ne i32 %t64, 63519
  br i1 %t65, label %then26, label %endif27
then26:
  %t66 = trunc i32 %t64 to i16
  %t67 = load i32, ptr %a1
  %t68 = add i32 %t55, %t67
  %t69 = getelementptr i16, ptr %t1, i32 %t68
  store i16 %t66, ptr %t69
  br label %endif27
endif27:
  %t70 = load i32, ptr %a1
  %t71 = add i32 %t70, 1
  store i32 %t71, ptr %a1
  br label %lc23
le25:
  %t72 = load i32, ptr %a2
  %t73 = add i32 %t72, 1
  store i32 %t73, ptr %a2
  br label %lc20
le22:
  %t74 = load i32, ptr %a4
  %t75 = add i32 %t74, 1
  store i32 %t75, ptr %a4
  br label %lc17
le19:
  %t76 = load i32, ptr %a3
  %t77 = add i32 %t76, 1
  store i32 %t77, ptr %a3
  br label %lc14
le16:
  ret void
}

define i32 @main(i32 %argc, ptr %argv) {
entry:
  %a1 = alloca i32
  %a2 = alloca i32
  %a3 = alloca i32
  %a4 = alloca i32
  %a5 = alloca i32
  %a6 = alloca i32
  %a7 = alloca i32
  %a8 = alloca i32
  %a9 = alloca i32
  %a10 = alloca i32
  %a11 = alloca i32
  %a12 = alloca i32
  %a13 = alloca i32
  %a14 = alloca i32
  store i32 60, ptr %a1
  store i32 10, ptr %a2
  store i32 500, ptr %a3
  store i32 0, ptr %a4
  store i32 0, ptr %a5
  store i32 1, ptr %a5
  br label %lc1
lc1:
  %t1 = load i32, ptr %a5
  %t2 = icmp slt i32 %t1, %argc
  br i1 %t2, label %lb2, label %le3
lb2:
  %t3 = load i32, ptr %a5
  %t4 = getelementptr ptr, ptr %argv, i32 %t3
  %t5 = load ptr, ptr %t4
  %t6 = getelementptr i8, ptr %t5, i32 0
  %t7 = load i8, ptr %t6
  %t8 = sext i8 %t7 to i32
  %t9 = icmp sge i32 %t8, 48
  %t10 = icmp sle i32 %t8, 57
  %t11 = and i1 %t9, %t10
  br i1 %t11, label %then4, label %endif5
then4:
  %t12 = call i32 @atoi(ptr %t5)
  store i32 %t12, ptr %a1
  br label %endif5
endif5:
  %t13 = icmp eq i32 %t8, 110
  br i1 %t13, label %then6, label %endif7
then6:
  store i32 0, ptr @readback
  br label %endif7
endif7:
  %t14 = icmp eq i32 %t8, 99
  br i1 %t14, label %then8, label %endif9
then8:
  %t15 = getelementptr i8, ptr %t5, i32 4
  %t16 = call i32 @atoi(ptr %t15)
  store i32 %t16, ptr %a3
  br label %endif9
endif9:
  %t17 = load i32, ptr %a5
  %t18 = add i32 %t17, 1
  store i32 %t18, ptr %a5
  br label %lc1
le3:
  %t19 = load i32, ptr %a1
  %t20 = icmp slt i32 %t19, 1
  br i1 %t20, label %then10, label %endif11
then10:
  store i32 1, ptr %a1
  br label %endif11
endif11:
  %t21 = load i32, ptr %a1
  %t22 = load i32, ptr %a2
  %t23 = icmp sge i32 %t22, %t21
  br i1 %t23, label %then12, label %endif13
then12:
  store i32 0, ptr %a2
  br label %endif13
endif13:
  %t24 = call ptr @malloc(i32 614400)
  store ptr %t24, ptr @fb
  store i32 -2128831035, ptr %a6
  store i32 0, ptr %a7
  store i32 0, ptr %a8
  store i32 0, ptr %a9
  store i32 0, ptr %a10
  store i32 0, ptr %a11
  store i32 0, ptr %a12
  store i32 0, ptr %a13
  store i32 0, ptr %a14
  call void @reset()
  %t25 = call i32 @SDL_GetTicks()
  store i32 %t25, ptr %a8
  %t26 = load i32, ptr %a8
  store i32 %t26, ptr %a9
  %t27 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc14
lc14:
  %t28 = load i32, ptr %a13
  %t29 = icmp slt i32 %t28, %t27
  br i1 %t29, label %lb15, label %le16
lb15:
  %t30 = load i32, ptr %a13
  %t31 = load i32, ptr %a2
  %t32 = icmp eq i32 %t30, %t31
  br i1 %t32, label %then17, label %endif18
then17:
  %t33 = call i32 @SDL_GetTicks()
  store i32 %t33, ptr %a9
  br label %endif18
endif18:
  %t34 = load i32, ptr %a6
  %t35 = call i32 @update(i32 %t34)
  store i32 %t35, ptr %a6
  call void @clear()
  call void @raster()
  %t36 = load i32, ptr %a13
  call void @overlay(i32 %t36)
  %t37 = load i32, ptr %a13
  %t38 = add i32 %t37, 1
  store i32 %t38, ptr %a13
  br label %lc14
le16:
  %t39 = call i32 @SDL_GetTicks()
  store i32 %t39, ptr %a10
  %t40 = load i32, ptr %a3
  store i32 0, ptr %a14
  br label %lc19
lc19:
  %t41 = load i32, ptr %a14
  %t42 = icmp slt i32 %t41, %t40
  br i1 %t42, label %lb20, label %le21
lb20:
  call void @reset()
  store i32 -2128831035, ptr %a7
  %t43 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc22
lc22:
  %t44 = load i32, ptr %a13
  %t45 = icmp slt i32 %t44, %t43
  br i1 %t45, label %lb23, label %le24
lb23:
  %t46 = load i32, ptr %a7
  %t47 = call i32 @update(i32 %t46)
  store i32 %t47, ptr %a7
  %t48 = load i32, ptr %a13
  %t49 = add i32 %t48, 1
  store i32 %t49, ptr %a13
  br label %lc22
le24:
  %t50 = load i32, ptr %a7
  %t51 = load i32, ptr %a6
  %t52 = icmp ne i32 %t50, %t51
  br i1 %t52, label %then25, label %endif26
then25:
  store i32 1, ptr %a12
  br label %endif26
endif26:
  %t53 = load i32, ptr %a14
  %t54 = add i32 %t53, 1
  store i32 %t54, ptr %a14
  br label %lc19
le21:
  %t55 = call i32 @SDL_GetTicks()
  store i32 %t55, ptr %a4
  %t56 = load i32, ptr %a3
  store i32 0, ptr %a14
  br label %lc27
lc27:
  %t57 = load i32, ptr %a14
  %t58 = icmp slt i32 %t57, %t56
  br i1 %t58, label %lb28, label %le29
lb28:
  call void @reset()
  store i32 -2128831035, ptr %a7
  %t59 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc30
lc30:
  %t60 = load i32, ptr %a13
  %t61 = icmp slt i32 %t60, %t59
  br i1 %t61, label %lb31, label %le32
lb31:
  %t62 = load i32, ptr %a7
  %t63 = call i32 @update(i32 %t62)
  store i32 %t63, ptr %a7
  %t64 = load i32, ptr %a13
  %t65 = add i32 %t64, 1
  store i32 %t65, ptr %a13
  br label %lc30
le32:
  %t66 = load i32, ptr %a7
  %t67 = load i32, ptr %a6
  %t68 = icmp ne i32 %t66, %t67
  br i1 %t68, label %then33, label %endif34
then33:
  store i32 1, ptr %a12
  br label %endif34
endif34:
  %t69 = load i32, ptr %a14
  %t70 = add i32 %t69, 1
  store i32 %t70, ptr %a14
  br label %lc27
le29:
  %t71 = call i32 @SDL_GetTicks()
  store i32 %t71, ptr %a11
  %t72 = load i32, ptr %a9
  %t73 = load i32, ptr %a10
  %t74 = sub i32 %t73, %t72
  %t75 = sitofp i32 %t74 to double
  %t76 = load i32, ptr %a2
  %t77 = load i32, ptr %a1
  %t78 = sub i32 %t77, %t76
  %t79 = sitofp i32 %t78 to double
  %t80 = fdiv double %t75, %t79
  %t81 = load i32, ptr %a1
  %t82 = load i32, ptr %a3
  %t83 = mul i32 %t82, %t81
  %t84 = sitofp i32 %t83 to double
  %t85 = fcmp ogt double %t84, 0x0000000000000000
  %t86 = load i32, ptr %a4
  %t87 = load i32, ptr %a11
  %t88 = sub i32 %t87, %t86
  %t89 = sitofp i32 %t88 to double
  %t90 = fdiv double %t89, %t84
  %t91 = select i1 %t85, double %t90, double 0x0000000000000000
  %t92 = load i32, ptr %a1
  %t93 = load i32, ptr @readback
  %t94 = load i32, ptr %a8
  %t95 = load i32, ptr %a9
  %t96 = sub i32 %t95, %t94
  %t97 = load i32, ptr %a9
  %t98 = load i32, ptr %a10
  %t99 = sub i32 %t98, %t97
  %t100 = call i32 (ptr, ...) @printf(ptr @.s1, i32 %t92, i32 %t93, i32 %t96, i32 %t99, double %t80, double %t91)
  %t101 = load i32, ptr %a12
  %t102 = xor i32 %t101, 1
  %t103 = load i32, ptr %a12
  %t104 = load i32, ptr %a6
  %t105 = call i32 (ptr, ...) @printf(ptr @.s2, i32 %t102, i32 %t103, i32 %t104)
  %t106 = load i32, ptr %a12
  ret i32 %t106
}
