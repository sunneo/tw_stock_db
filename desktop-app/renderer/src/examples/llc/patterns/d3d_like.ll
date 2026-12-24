; d3d_like.ll -- examples/wine/patterns/d3d_like.exe 的對照組（由 _gen/_gen_like.py 產生，不要手改）。
; 用法：lli d3d_like.ll [格數=60] [cpu=500]。畫面只留在記憶體。

declare i32 @atoi(ptr)
declare i32 @SDL_GetTicks()
declare ptr @malloc(i32)
declare i32 @printf(ptr, ...)

@.s1 = private constant [114 x i8] c"PERF d3d_like frames=%d warm_ms=%d steady_ms=%d ms_per_frame=%.3f cpu_ms_per_frame=%.4f raster=llvm backend=wasm\0A\00"
@.s2 = private constant [47 x i8] c"RESULT d3d_like pass=%d fail=%d checksum=%08x\0A\00"
@fb = global ptr null
@zb = global ptr null
@textured = global i32 0
@blend = global i32 0
@ztest = global i32 0
@color = global i32 0
@texbase = global i32 0
@texsize = global i32 0
@tex = private constant [1024 x i32] [i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 64800, i32 64800, i32 64800, i32 64800, i32 9609, i32 9609, i32 9609, i32 9609, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 32400, i32 32400, i32 32400, i32 32400, i32 11722, i32 11722, i32 11722, i32 11722, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 16200, i32 16200, i32 16200, i32 16200, i32 13835, i32 13835, i32 13835, i32 13835, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948, i32 8100, i32 8100, i32 8100, i32 8100, i32 15948, i32 15948, i32 15948, i32 15948]
@quv = private constant [12 x i32] [i32 0, i32 0, i32 1, i32 0, i32 1, i32 1, i32 0, i32 0, i32 1, i32 1, i32 0, i32 1]
@cs = global [200 x double] zeroinitializer
@sn = global [200 x double] zeroinitializer
@proj = global [16 x double] zeroinitializer
@wm = global [16 x double] zeroinitializer
@mm = global [16 x double] zeroinitializer
@vf = global [6000 x float] zeroinitializer

define void @reset() {
entry:
  %a1 = alloca i32
  store i32 0, ptr %a1
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t1 = load i32, ptr %a1
  %t2 = icmp slt i32 %t1, 200
  br i1 %t2, label %lb2, label %le3
lb2:
  %t3 = load i32, ptr %a1
  %t4 = getelementptr double, ptr @cs, i32 %t3
  store double 0x3FF0000000000000, ptr %t4
  %t5 = load i32, ptr %a1
  %t6 = getelementptr double, ptr @sn, i32 %t5
  store double 0x0000000000000000, ptr %t6
  %t7 = load i32, ptr %a1
  %t8 = add i32 %t7, 1
  store i32 %t8, ptr %a1
  br label %lc1
le3:
  ret void
}

define void @mul() {
entry:
  %a1 = alloca i32
  %a2 = alloca i32
  %a3 = alloca i32
  %a4 = alloca double
  store i32 0, ptr %a1
  store i32 0, ptr %a2
  store i32 0, ptr %a3
  store double 0x0000000000000000, ptr %a4
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t1 = load i32, ptr %a1
  %t2 = icmp slt i32 %t1, 4
  br i1 %t2, label %lb2, label %le3
lb2:
  store i32 0, ptr %a2
  br label %lc4
lc4:
  %t3 = load i32, ptr %a2
  %t4 = icmp slt i32 %t3, 4
  br i1 %t4, label %lb5, label %le6
lb5:
  store double 0x0000000000000000, ptr %a4
  store i32 0, ptr %a3
  br label %lc7
lc7:
  %t5 = load i32, ptr %a3
  %t6 = icmp slt i32 %t5, 4
  br i1 %t6, label %lb8, label %le9
lb8:
  %t7 = load double, ptr %a4
  %t8 = load i32, ptr %a1
  %t9 = mul i32 %t8, 4
  %t10 = load i32, ptr %a3
  %t11 = add i32 %t9, %t10
  %t12 = getelementptr double, ptr @wm, i32 %t11
  %t13 = load double, ptr %t12
  %t14 = load i32, ptr %a3
  %t15 = mul i32 %t14, 4
  %t16 = load i32, ptr %a2
  %t17 = add i32 %t15, %t16
  %t18 = getelementptr double, ptr @proj, i32 %t17
  %t19 = load double, ptr %t18
  %t20 = fmul double %t13, %t19
  %t21 = fadd double %t7, %t20
  store double %t21, ptr %a4
  %t22 = load i32, ptr %a3
  %t23 = add i32 %t22, 1
  store i32 %t23, ptr %a3
  br label %lc7
le9:
  %t24 = load double, ptr %a4
  %t25 = load i32, ptr %a1
  %t26 = mul i32 %t25, 4
  %t27 = load i32, ptr %a2
  %t28 = add i32 %t26, %t27
  %t29 = getelementptr double, ptr @mm, i32 %t28
  store double %t24, ptr %t29
  %t30 = load i32, ptr %a2
  %t31 = add i32 %t30, 1
  store i32 %t31, ptr %a2
  br label %lc4
le6:
  %t32 = load i32, ptr %a1
  %t33 = add i32 %t32, 1
  store i32 %t33, ptr %a1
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
  store i32 0, ptr %a3
  br label %lc1
lc1:
  %t1 = load i32, ptr %a3
  %t2 = icmp slt i32 %t1, 16
  br i1 %t2, label %lb2, label %le3
lb2:
  %t3 = load i32, ptr %a3
  %t4 = getelementptr double, ptr @proj, i32 %t3
  store double 0x0000000000000000, ptr %t4
  %t5 = load i32, ptr %a3
  %t6 = add i32 %t5, 1
  store i32 %t6, ptr %a3
  br label %lc1
le3:
  %t7 = getelementptr double, ptr @proj, i32 0
  store double 0x3FF599999999999A, ptr %t7
  %t8 = getelementptr double, ptr @proj, i32 5
  store double 0x3FFCCCCCCCCCCCCD, ptr %t8
  %t9 = getelementptr double, ptr @proj, i32 10
  store double 0x3FF0295FAD40A57F, ptr %t9
  %t10 = getelementptr double, ptr @proj, i32 11
  store double 0x3FF0000000000000, ptr %t10
  %t11 = getelementptr double, ptr @proj, i32 14
  store double 0xBFF0295FAD40A57F, ptr %t11
  store i32 0, ptr %a2
  br label %lc4
lc4:
  %t12 = load i32, ptr %a2
  %t13 = icmp slt i32 %t12, 200
  br i1 %t13, label %lb5, label %le6
lb5:
  %t14 = load i32, ptr %a2
  %t15 = getelementptr double, ptr @cs, i32 %t14
  %t16 = load double, ptr %t15
  %t17 = load i32, ptr %a2
  %t18 = getelementptr double, ptr @sn, i32 %t17
  %t19 = load double, ptr %t18
  %t20 = fmul double %t16, 0x3FEFFC505A355CF6
  %t21 = fmul double %t19, 0x3F9EB723F19667C6
  %t22 = fsub double %t20, %t21
  %t23 = fmul double %t19, 0x3FEFFC505A355CF6
  %t24 = fmul double %t16, 0x3F9EB723F19667C6
  %t25 = fadd double %t23, %t24
  %t26 = load i32, ptr %a2
  %t27 = getelementptr double, ptr @cs, i32 %t26
  store double %t22, ptr %t27
  %t28 = load i32, ptr %a2
  %t29 = getelementptr double, ptr @sn, i32 %t28
  store double %t25, ptr %t29
  store i32 0, ptr %a3
  br label %lc7
lc7:
  %t30 = load i32, ptr %a3
  %t31 = icmp slt i32 %t30, 16
  br i1 %t31, label %lb8, label %le9
lb8:
  %t32 = load i32, ptr %a3
  %t33 = getelementptr double, ptr @wm, i32 %t32
  store double 0x0000000000000000, ptr %t33
  %t34 = load i32, ptr %a3
  %t35 = add i32 %t34, 1
  store i32 %t35, ptr %a3
  br label %lc7
le9:
  %t36 = getelementptr double, ptr @wm, i32 0
  store double %t22, ptr %t36
  %t37 = getelementptr double, ptr @wm, i32 2
  store double %t25, ptr %t37
  %t38 = getelementptr double, ptr @wm, i32 5
  store double 0x3FF0000000000000, ptr %t38
  %t39 = fsub double 0x0000000000000000, %t25
  %t40 = getelementptr double, ptr @wm, i32 8
  store double %t39, ptr %t40
  %t41 = getelementptr double, ptr @wm, i32 10
  store double %t22, ptr %t41
  %t42 = getelementptr double, ptr @wm, i32 15
  store double 0x3FF0000000000000, ptr %t42
  %t43 = load i32, ptr %a2
  %t44 = srem i32 %t43, 20
  %t45 = sitofp i32 %t44 to double
  %t46 = fmul double %t45, 0x3FE0000000000000
  %t47 = fsub double %t46, 0x4013000000000000
  %t48 = getelementptr double, ptr @wm, i32 12
  store double %t47, ptr %t48
  %t49 = load i32, ptr %a2
  %t50 = sdiv i32 %t49, 20
  %t51 = sitofp i32 %t50 to double
  %t52 = fmul double %t51, 0x3FE0000000000000
  %t53 = fsub double %t52, 0x4002000000000000
  %t54 = getelementptr double, ptr @wm, i32 13
  store double %t53, ptr %t54
  %t55 = load i32, ptr %a2
  %t56 = mul i32 %t55, 37
  %t57 = srem i32 %t56, 100
  %t58 = sitofp i32 %t57 to double
  %t59 = fdiv double %t58, 0x4049000000000000
  %t60 = fadd double %t59, 0x4018000000000000
  %t61 = getelementptr double, ptr @wm, i32 14
  store double %t60, ptr %t61
  call void @mul()
  store i32 0, ptr %a3
  br label %lc10
lc10:
  %t62 = load i32, ptr %a3
  %t63 = icmp slt i32 %t62, 6
  br i1 %t63, label %lb11, label %le12
lb11:
  %t64 = load i32, ptr %a3
  %t65 = mul i32 %t64, 2
  %t66 = getelementptr i32, ptr @quv, i32 %t65
  %t67 = load i32, ptr %t66
  %t68 = load i32, ptr %a3
  %t69 = mul i32 %t68, 2
  %t70 = add i32 %t69, 1
  %t71 = getelementptr i32, ptr @quv, i32 %t70
  %t72 = load i32, ptr %t71
  %t73 = sitofp i32 %t67 to double
  %t74 = fmul double %t73, 0x3FE3333333333333
  %t75 = fsub double %t74, 0x3FD3333333333333
  %t76 = sitofp i32 %t72 to double
  %t77 = fmul double %t76, 0x3FE3333333333333
  %t78 = fsub double %t77, 0x3FD3333333333333
  %t79 = getelementptr double, ptr @mm, i32 0
  %t80 = load double, ptr %t79
  %t81 = fmul double %t75, %t80
  %t82 = getelementptr double, ptr @mm, i32 4
  %t83 = load double, ptr %t82
  %t84 = fmul double %t78, %t83
  %t85 = fadd double %t81, %t84
  %t86 = getelementptr double, ptr @mm, i32 12
  %t87 = load double, ptr %t86
  %t88 = fadd double %t85, %t87
  %t89 = getelementptr double, ptr @mm, i32 1
  %t90 = load double, ptr %t89
  %t91 = fmul double %t75, %t90
  %t92 = getelementptr double, ptr @mm, i32 5
  %t93 = load double, ptr %t92
  %t94 = fmul double %t78, %t93
  %t95 = fadd double %t91, %t94
  %t96 = getelementptr double, ptr @mm, i32 13
  %t97 = load double, ptr %t96
  %t98 = fadd double %t95, %t97
  %t99 = getelementptr double, ptr @mm, i32 2
  %t100 = load double, ptr %t99
  %t101 = fmul double %t75, %t100
  %t102 = getelementptr double, ptr @mm, i32 6
  %t103 = load double, ptr %t102
  %t104 = fmul double %t78, %t103
  %t105 = fadd double %t101, %t104
  %t106 = getelementptr double, ptr @mm, i32 14
  %t107 = load double, ptr %t106
  %t108 = fadd double %t105, %t107
  %t109 = getelementptr double, ptr @mm, i32 3
  %t110 = load double, ptr %t109
  %t111 = fmul double %t75, %t110
  %t112 = getelementptr double, ptr @mm, i32 7
  %t113 = load double, ptr %t112
  %t114 = fmul double %t78, %t113
  %t115 = fadd double %t111, %t114
  %t116 = getelementptr double, ptr @mm, i32 15
  %t117 = load double, ptr %t116
  %t118 = fadd double %t115, %t117
  %t119 = fdiv double 0x3FF0000000000000, %t118
  %t120 = fmul double %t88, %t119
  %t121 = fmul double %t120, 0x4074000000000000
  %t122 = fadd double %t121, 0x4074000000000000
  %t123 = fmul double %t98, %t119
  %t124 = fmul double %t123, 0x406E000000000000
  %t125 = fsub double 0x406E000000000000, %t124
  %t126 = fmul double %t108, %t119
  %t127 = load i32, ptr %a2
  %t128 = mul i32 %t127, 6
  %t129 = load i32, ptr %a3
  %t130 = add i32 %t128, %t129
  %t131 = mul i32 %t130, 5
  %t132 = fptrunc double %t122 to float
  %t133 = getelementptr float, ptr @vf, i32 %t131
  store float %t132, ptr %t133
  %t134 = fptrunc double %t125 to float
  %t135 = add i32 %t131, 1
  %t136 = getelementptr float, ptr @vf, i32 %t135
  store float %t134, ptr %t136
  %t137 = fptrunc double %t126 to float
  %t138 = add i32 %t131, 2
  %t139 = getelementptr float, ptr @vf, i32 %t138
  store float %t137, ptr %t139
  %t140 = sitofp i32 %t67 to float
  %t141 = add i32 %t131, 3
  %t142 = getelementptr float, ptr @vf, i32 %t141
  store float %t140, ptr %t142
  %t143 = sitofp i32 %t72 to float
  %t144 = add i32 %t131, 4
  %t145 = getelementptr float, ptr @vf, i32 %t144
  store float %t143, ptr %t145
  %t146 = fmul double %t122, 0x4030000000000000
  %t147 = fptosi double %t146 to i32
  %t148 = load i32, ptr %a1
  %t149 = xor i32 %t148, %t147
  %t150 = mul i32 %t149, 16777619
  store i32 %t150, ptr %a1
  %t151 = fmul double %t125, 0x4030000000000000
  %t152 = fptosi double %t151 to i32
  %t153 = load i32, ptr %a1
  %t154 = xor i32 %t153, %t152
  %t155 = mul i32 %t154, 16777619
  store i32 %t155, ptr %a1
  %t156 = fmul double %t126, 0x40F0000000000000
  %t157 = fptosi double %t156 to i32
  %t158 = load i32, ptr %a1
  %t159 = xor i32 %t158, %t157
  %t160 = mul i32 %t159, 16777619
  store i32 %t160, ptr %a1
  %t161 = load i32, ptr %a3
  %t162 = add i32 %t161, 1
  store i32 %t162, ptr %a3
  br label %lc10
le12:
  %t163 = load i32, ptr %a2
  %t164 = add i32 %t163, 1
  store i32 %t164, ptr %a2
  br label %lc4
le6:
  %t165 = load i32, ptr %a1
  ret i32 %t165
}

define void @raster(i32 %a, i32 %b, i32 %c) {
entry:
  %a1 = alloca i32
  %a2 = alloca i32
  %a3 = alloca i32
  %a4 = alloca i32
  %a5 = alloca i32
  %a6 = alloca i32
  %a7 = alloca float
  %a8 = alloca float
  %a9 = alloca i32
  %a10 = alloca i32
  %t1 = mul i32 %a, 5
  %t2 = mul i32 %b, 5
  %t3 = mul i32 %c, 5
  %t4 = add i32 %t1, 0
  %t5 = getelementptr float, ptr @vf, i32 %t4
  %t6 = load float, ptr %t5
  %t7 = add i32 %t1, 1
  %t8 = getelementptr float, ptr @vf, i32 %t7
  %t9 = load float, ptr %t8
  %t10 = add i32 %t1, 2
  %t11 = getelementptr float, ptr @vf, i32 %t10
  %t12 = load float, ptr %t11
  %t13 = add i32 %t1, 3
  %t14 = getelementptr float, ptr @vf, i32 %t13
  %t15 = load float, ptr %t14
  %t16 = add i32 %t1, 4
  %t17 = getelementptr float, ptr @vf, i32 %t16
  %t18 = load float, ptr %t17
  %t19 = add i32 %t2, 0
  %t20 = getelementptr float, ptr @vf, i32 %t19
  %t21 = load float, ptr %t20
  %t22 = add i32 %t2, 1
  %t23 = getelementptr float, ptr @vf, i32 %t22
  %t24 = load float, ptr %t23
  %t25 = add i32 %t2, 2
  %t26 = getelementptr float, ptr @vf, i32 %t25
  %t27 = load float, ptr %t26
  %t28 = add i32 %t2, 3
  %t29 = getelementptr float, ptr @vf, i32 %t28
  %t30 = load float, ptr %t29
  %t31 = add i32 %t2, 4
  %t32 = getelementptr float, ptr @vf, i32 %t31
  %t33 = load float, ptr %t32
  %t34 = add i32 %t3, 0
  %t35 = getelementptr float, ptr @vf, i32 %t34
  %t36 = load float, ptr %t35
  %t37 = add i32 %t3, 1
  %t38 = getelementptr float, ptr @vf, i32 %t37
  %t39 = load float, ptr %t38
  %t40 = add i32 %t3, 2
  %t41 = getelementptr float, ptr @vf, i32 %t40
  %t42 = load float, ptr %t41
  %t43 = add i32 %t3, 3
  %t44 = getelementptr float, ptr @vf, i32 %t43
  %t45 = load float, ptr %t44
  %t46 = add i32 %t3, 4
  %t47 = getelementptr float, ptr @vf, i32 %t46
  %t48 = load float, ptr %t47
  %t49 = load ptr, ptr @fb
  %t50 = load ptr, ptr @zb
  %t51 = load i32, ptr @textured
  %t52 = load i32, ptr @blend
  %t53 = load i32, ptr @ztest
  %t54 = load i32, ptr @color
  %t55 = load i32, ptr @texbase
  %t56 = load i32, ptr @texsize
  store i32 0, ptr %a1
  store i32 0, ptr %a2
  store i32 0, ptr %a3
  store i32 0, ptr %a4
  store i32 0, ptr %a5
  store i32 0, ptr %a6
  store float 0x0000000000000000, ptr %a7
  store float 0x0000000000000000, ptr %a8
  %t57 = fsub float %t21, %t6
  %t58 = fsub float %t39, %t9
  %t59 = fmul float %t57, %t58
  %t60 = fsub float %t24, %t9
  %t61 = fsub float %t36, %t6
  %t62 = fmul float %t60, %t61
  %t63 = fsub float %t59, %t62
  %t64 = fcmp one float %t63, 0x0000000000000000
  br i1 %t64, label %then1, label %endif2
then1:
  %t65 = fcmp olt float %t6, %t21
  %t66 = select i1 %t65, float %t6, float %t21
  %t67 = fcmp olt float %t66, %t36
  %t68 = select i1 %t67, float %t66, float %t36
  %t69 = fptosi float %t68 to i32
  %t70 = icmp slt i32 %t69, 0
  %t71 = select i1 %t70, i32 0, i32 %t69
  %t72 = icmp sgt i32 %t71, 640
  %t73 = select i1 %t72, i32 640, i32 %t71
  store i32 %t73, ptr %a3
  %t74 = fcmp ogt float %t6, %t21
  %t75 = select i1 %t74, float %t6, float %t21
  %t76 = fcmp ogt float %t75, %t36
  %t77 = select i1 %t76, float %t75, float %t36
  %t78 = fptosi float %t77 to i32
  %t79 = add i32 %t78, 1
  %t80 = icmp slt i32 %t79, 0
  %t81 = select i1 %t80, i32 0, i32 %t79
  %t82 = icmp sgt i32 %t81, 640
  %t83 = select i1 %t82, i32 640, i32 %t81
  store i32 %t83, ptr %a4
  %t84 = fcmp olt float %t9, %t24
  %t85 = select i1 %t84, float %t9, float %t24
  %t86 = fcmp olt float %t85, %t39
  %t87 = select i1 %t86, float %t85, float %t39
  %t88 = fptosi float %t87 to i32
  %t89 = icmp slt i32 %t88, 0
  %t90 = select i1 %t89, i32 0, i32 %t88
  %t91 = icmp sgt i32 %t90, 480
  %t92 = select i1 %t91, i32 480, i32 %t90
  store i32 %t92, ptr %a5
  %t93 = fcmp ogt float %t9, %t24
  %t94 = select i1 %t93, float %t9, float %t24
  %t95 = fcmp ogt float %t94, %t39
  %t96 = select i1 %t95, float %t94, float %t39
  %t97 = fptosi float %t96 to i32
  %t98 = add i32 %t97, 1
  %t99 = icmp slt i32 %t98, 0
  %t100 = select i1 %t99, i32 0, i32 %t98
  %t101 = icmp sgt i32 %t100, 480
  %t102 = select i1 %t101, i32 480, i32 %t100
  store i32 %t102, ptr %a6
  %t103 = fdiv float 0x3FF0000000000000, %t63
  %t104 = fsub float %t24, %t39
  %t105 = fmul float %t104, %t103
  %t106 = fsub float %t39, %t9
  %t107 = fmul float %t106, %t103
  %t108 = load i32, ptr %a5
  %t109 = load i32, ptr %a6
  store i32 %t108, ptr %a2
  br label %lc3
lc3:
  %t110 = load i32, ptr %a2
  %t111 = icmp slt i32 %t110, %t109
  br i1 %t111, label %lb4, label %le5
lb4:
  %t112 = load i32, ptr %a2
  %t113 = sitofp i32 %t112 to float
  %t114 = fadd float %t113, 0x3FE0000000000000
  %t115 = load i32, ptr %a3
  %t116 = sitofp i32 %t115 to float
  %t117 = fadd float %t116, 0x3FE0000000000000
  %t118 = fsub float %t21, %t117
  %t119 = fsub float %t39, %t114
  %t120 = fmul float %t118, %t119
  %t121 = fsub float %t24, %t114
  %t122 = fsub float %t36, %t117
  %t123 = fmul float %t121, %t122
  %t124 = fsub float %t120, %t123
  %t125 = fmul float %t124, %t103
  store float %t125, ptr %a7
  %t126 = fsub float %t36, %t117
  %t127 = fsub float %t9, %t114
  %t128 = fmul float %t126, %t127
  %t129 = fsub float %t39, %t114
  %t130 = fsub float %t6, %t117
  %t131 = fmul float %t129, %t130
  %t132 = fsub float %t128, %t131
  %t133 = fmul float %t132, %t103
  store float %t133, ptr %a8
  %t134 = load i32, ptr %a2
  %t135 = mul i32 %t134, 640
  %t136 = load i32, ptr %a3
  %t137 = load i32, ptr %a4
  store i32 %t136, ptr %a1
  br label %lc6
lc6:
  %t138 = load i32, ptr %a1
  %t139 = icmp slt i32 %t138, %t137
  br i1 %t139, label %lb7, label %le8
lb7:
  %t140 = load float, ptr %a7
  %t141 = load float, ptr %a8
  %t142 = fsub float 0x3FF0000000000000, %t140
  %t143 = fsub float %t142, %t141
  %t144 = fcmp oge float %t140, 0x0000000000000000
  %t145 = fcmp oge float %t141, 0x0000000000000000
  %t146 = and i1 %t144, %t145
  %t147 = fcmp oge float %t143, 0x0000000000000000
  %t148 = and i1 %t146, %t147
  br i1 %t148, label %then9, label %endif10
then9:
  %t149 = load i32, ptr %a1
  %t150 = add i32 %t135, %t149
  store i32 1, ptr %a9
  %t151 = icmp ne i32 %t53, 0
  br i1 %t151, label %then11, label %endif12
then11:
  %t152 = fmul float %t140, %t12
  %t153 = fmul float %t141, %t27
  %t154 = fadd float %t152, %t153
  %t155 = fmul float %t143, %t42
  %t156 = fadd float %t154, %t155
  %t157 = getelementptr float, ptr %t50, i32 %t150
  %t158 = load float, ptr %t157
  %t159 = fcmp ole float %t156, %t158
  br i1 %t159, label %then13, label %endif14
then13:
  %t160 = getelementptr float, ptr %t50, i32 %t150
  store float %t156, ptr %t160
  br label %endif14
endif14:
  %t161 = getelementptr float, ptr %t50, i32 %t150
  %t162 = load float, ptr %t161
  %t163 = fcmp ogt float %t156, %t162
  br i1 %t163, label %then15, label %endif16
then15:
  store i32 0, ptr %a9
  br label %endif16
endif16:
  br label %endif12
endif12:
  %t164 = load i32, ptr %a9
  %t165 = icmp ne i32 %t164, 0
  br i1 %t165, label %then17, label %endif18
then17:
  store i32 %t54, ptr %a10
  %t166 = icmp ne i32 %t51, 0
  br i1 %t166, label %then19, label %endif20
then19:
  %t167 = fmul float %t140, %t15
  %t168 = fmul float %t141, %t30
  %t169 = fadd float %t167, %t168
  %t170 = fmul float %t143, %t45
  %t171 = fadd float %t169, %t170
  %t172 = fmul float %t140, %t18
  %t173 = fmul float %t141, %t33
  %t174 = fadd float %t172, %t173
  %t175 = fmul float %t143, %t48
  %t176 = fadd float %t174, %t175
  %t177 = sitofp i32 %t56 to float
  %t178 = fmul float %t176, %t177
  %t179 = fptosi float %t178 to i32
  %t180 = sub i32 %t56, 1
  %t181 = and i32 %t179, %t180
  %t182 = fmul float %t171, %t177
  %t183 = fptosi float %t182 to i32
  %t184 = sub i32 %t56, 1
  %t185 = and i32 %t183, %t184
  %t186 = mul i32 %t181, %t56
  %t187 = add i32 %t55, %t186
  %t188 = add i32 %t187, %t185
  %t189 = getelementptr i32, ptr @tex, i32 %t188
  %t190 = load i32, ptr %t189
  %t191 = ashr i32 %t190, 11
  %t192 = and i32 %t191, 31
  %t193 = ashr i32 %t54, 11
  %t194 = and i32 %t193, 31
  %t195 = mul i32 %t192, %t194
  %t196 = sdiv i32 %t195, 31
  %t197 = ashr i32 %t190, 5
  %t198 = and i32 %t197, 63
  %t199 = ashr i32 %t54, 5
  %t200 = and i32 %t199, 63
  %t201 = mul i32 %t198, %t200
  %t202 = sdiv i32 %t201, 63
  %t203 = and i32 %t190, 31
  %t204 = and i32 %t54, 31
  %t205 = mul i32 %t203, %t204
  %t206 = sdiv i32 %t205, 31
  %t207 = shl i32 %t196, 11
  %t208 = shl i32 %t202, 5
  %t209 = or i32 %t207, %t208
  %t210 = or i32 %t209, %t206
  store i32 %t210, ptr %a10
  br label %endif20
endif20:
  %t211 = icmp ne i32 %t52, 0
  br i1 %t211, label %then21, label %endif22
then21:
  %t212 = getelementptr i16, ptr %t49, i32 %t150
  %t213 = load i16, ptr %t212
  %t214 = zext i16 %t213 to i32
  %t215 = load i32, ptr %a10
  %t216 = and i32 %t215, 63454
  %t217 = sdiv i32 %t216, 2
  %t218 = and i32 %t214, 63454
  %t219 = sdiv i32 %t218, 2
  %t220 = add i32 %t217, %t219
  store i32 %t220, ptr %a10
  br label %endif22
endif22:
  %t221 = load i32, ptr %a10
  %t222 = trunc i32 %t221 to i16
  %t223 = getelementptr i16, ptr %t49, i32 %t150
  store i16 %t222, ptr %t223
  br label %endif18
endif18:
  br label %endif10
endif10:
  %t224 = load float, ptr %a7
  %t225 = fadd float %t224, %t105
  store float %t225, ptr %a7
  %t226 = load float, ptr %a8
  %t227 = fadd float %t226, %t107
  store float %t227, ptr %a8
  %t228 = load i32, ptr %a1
  %t229 = add i32 %t228, 1
  store i32 %t229, ptr %a1
  br label %lc6
le8:
  %t230 = load i32, ptr %a2
  %t231 = add i32 %t230, 1
  store i32 %t231, ptr %a2
  br label %lc3
le5:
  br label %endif2
endif2:
  ret void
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
  %t8 = load ptr, ptr @zb
  store i32 0, ptr %a1
  br label %lc4
lc4:
  %t9 = load i32, ptr %a1
  %t10 = icmp slt i32 %t9, 307200
  br i1 %t10, label %lb5, label %le6
lb5:
  %t11 = load i32, ptr %a1
  %t12 = getelementptr float, ptr %t8, i32 %t11
  store float 0x3FF0000000000000, ptr %t12
  %t13 = load i32, ptr %a1
  %t14 = add i32 %t13, 1
  store i32 %t14, ptr %a1
  br label %lc4
le6:
  ret void
}

define void @draw() {
entry:
  %a1 = alloca i32
  store i32 0, ptr %a1
  store i32 1, ptr @textured
  store i32 1, ptr @ztest
  store i32 16, ptr @texsize
  store i32 65535, ptr @color
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t1 = load i32, ptr %a1
  %t2 = icmp slt i32 %t1, 200
  br i1 %t2, label %lb2, label %le3
lb2:
  %t3 = load i32, ptr %a1
  %t4 = srem i32 %t3, 4
  %t5 = mul i32 %t4, 256
  store i32 %t5, ptr @texbase
  %t6 = load i32, ptr %a1
  %t7 = and i32 %t6, 3
  %t8 = icmp eq i32 %t7, 3
  %t9 = select i1 %t8, i32 1, i32 0
  store i32 %t9, ptr @blend
  %t10 = load i32, ptr %a1
  %t11 = mul i32 %t10, 6
  %t12 = add i32 %t11, 1
  %t13 = add i32 %t11, 2
  call void @raster(i32 %t11, i32 %t12, i32 %t13)
  %t14 = add i32 %t11, 3
  %t15 = add i32 %t11, 4
  %t16 = add i32 %t11, 5
  call void @raster(i32 %t14, i32 %t15, i32 %t16)
  %t17 = load i32, ptr %a1
  %t18 = add i32 %t17, 1
  store i32 %t18, ptr %a1
  br label %lc1
le3:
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
  %t13 = icmp eq i32 %t8, 99
  br i1 %t13, label %then6, label %endif7
then6:
  %t14 = getelementptr i8, ptr %t5, i32 4
  %t15 = call i32 @atoi(ptr %t14)
  store i32 %t15, ptr %a3
  br label %endif7
endif7:
  %t16 = load i32, ptr %a5
  %t17 = add i32 %t16, 1
  store i32 %t17, ptr %a5
  br label %lc1
le3:
  %t18 = load i32, ptr %a1
  %t19 = icmp slt i32 %t18, 1
  br i1 %t19, label %then8, label %endif9
then8:
  store i32 1, ptr %a1
  br label %endif9
endif9:
  %t20 = load i32, ptr %a1
  %t21 = load i32, ptr %a2
  %t22 = icmp sge i32 %t21, %t20
  br i1 %t22, label %then10, label %endif11
then10:
  store i32 0, ptr %a2
  br label %endif11
endif11:
  %t23 = call ptr @malloc(i32 614400)
  store ptr %t23, ptr @fb
  %t24 = call ptr @malloc(i32 1228800)
  store ptr %t24, ptr @zb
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
  br label %lc12
lc12:
  %t28 = load i32, ptr %a13
  %t29 = icmp slt i32 %t28, %t27
  br i1 %t29, label %lb13, label %le14
lb13:
  %t30 = load i32, ptr %a13
  %t31 = load i32, ptr %a2
  %t32 = icmp eq i32 %t30, %t31
  br i1 %t32, label %then15, label %endif16
then15:
  %t33 = call i32 @SDL_GetTicks()
  store i32 %t33, ptr %a9
  br label %endif16
endif16:
  %t34 = load i32, ptr %a6
  %t35 = call i32 @update(i32 %t34)
  store i32 %t35, ptr %a6
  call void @clear()
  call void @draw()
  %t36 = load i32, ptr %a13
  %t37 = add i32 %t36, 1
  store i32 %t37, ptr %a13
  br label %lc12
le14:
  %t38 = call i32 @SDL_GetTicks()
  store i32 %t38, ptr %a10
  %t39 = load i32, ptr %a3
  store i32 0, ptr %a14
  br label %lc17
lc17:
  %t40 = load i32, ptr %a14
  %t41 = icmp slt i32 %t40, %t39
  br i1 %t41, label %lb18, label %le19
lb18:
  call void @reset()
  store i32 -2128831035, ptr %a7
  %t42 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc20
lc20:
  %t43 = load i32, ptr %a13
  %t44 = icmp slt i32 %t43, %t42
  br i1 %t44, label %lb21, label %le22
lb21:
  %t45 = load i32, ptr %a7
  %t46 = call i32 @update(i32 %t45)
  store i32 %t46, ptr %a7
  %t47 = load i32, ptr %a13
  %t48 = add i32 %t47, 1
  store i32 %t48, ptr %a13
  br label %lc20
le22:
  %t49 = load i32, ptr %a7
  %t50 = load i32, ptr %a6
  %t51 = icmp ne i32 %t49, %t50
  br i1 %t51, label %then23, label %endif24
then23:
  store i32 1, ptr %a12
  br label %endif24
endif24:
  %t52 = load i32, ptr %a14
  %t53 = add i32 %t52, 1
  store i32 %t53, ptr %a14
  br label %lc17
le19:
  %t54 = call i32 @SDL_GetTicks()
  store i32 %t54, ptr %a4
  %t55 = load i32, ptr %a3
  store i32 0, ptr %a14
  br label %lc25
lc25:
  %t56 = load i32, ptr %a14
  %t57 = icmp slt i32 %t56, %t55
  br i1 %t57, label %lb26, label %le27
lb26:
  call void @reset()
  store i32 -2128831035, ptr %a7
  %t58 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc28
lc28:
  %t59 = load i32, ptr %a13
  %t60 = icmp slt i32 %t59, %t58
  br i1 %t60, label %lb29, label %le30
lb29:
  %t61 = load i32, ptr %a7
  %t62 = call i32 @update(i32 %t61)
  store i32 %t62, ptr %a7
  %t63 = load i32, ptr %a13
  %t64 = add i32 %t63, 1
  store i32 %t64, ptr %a13
  br label %lc28
le30:
  %t65 = load i32, ptr %a7
  %t66 = load i32, ptr %a6
  %t67 = icmp ne i32 %t65, %t66
  br i1 %t67, label %then31, label %endif32
then31:
  store i32 1, ptr %a12
  br label %endif32
endif32:
  %t68 = load i32, ptr %a14
  %t69 = add i32 %t68, 1
  store i32 %t69, ptr %a14
  br label %lc25
le27:
  %t70 = call i32 @SDL_GetTicks()
  store i32 %t70, ptr %a11
  %t71 = load i32, ptr %a9
  %t72 = load i32, ptr %a10
  %t73 = sub i32 %t72, %t71
  %t74 = sitofp i32 %t73 to double
  %t75 = load i32, ptr %a2
  %t76 = load i32, ptr %a1
  %t77 = sub i32 %t76, %t75
  %t78 = sitofp i32 %t77 to double
  %t79 = fdiv double %t74, %t78
  %t80 = load i32, ptr %a1
  %t81 = load i32, ptr %a3
  %t82 = mul i32 %t81, %t80
  %t83 = sitofp i32 %t82 to double
  %t84 = fcmp ogt double %t83, 0x0000000000000000
  %t85 = load i32, ptr %a4
  %t86 = load i32, ptr %a11
  %t87 = sub i32 %t86, %t85
  %t88 = sitofp i32 %t87 to double
  %t89 = fdiv double %t88, %t83
  %t90 = select i1 %t84, double %t89, double 0x0000000000000000
  %t91 = load i32, ptr %a1
  %t92 = load i32, ptr %a8
  %t93 = load i32, ptr %a9
  %t94 = sub i32 %t93, %t92
  %t95 = load i32, ptr %a9
  %t96 = load i32, ptr %a10
  %t97 = sub i32 %t96, %t95
  %t98 = call i32 (ptr, ...) @printf(ptr @.s1, i32 %t91, i32 %t94, i32 %t97, double %t79, double %t90)
  %t99 = load i32, ptr %a12
  %t100 = xor i32 %t99, 1
  %t101 = load i32, ptr %a12
  %t102 = load i32, ptr %a6
  %t103 = call i32 (ptr, ...) @printf(ptr @.s2, i32 %t100, i32 %t101, i32 %t102)
  %t104 = load i32, ptr %a12
  ret i32 %t104
}
