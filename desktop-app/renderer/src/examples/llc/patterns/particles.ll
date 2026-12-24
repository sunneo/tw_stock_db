; particles.ll -- examples/wine/patterns/particles.exe 的對照組（由 _gen/_gen_particles.py 產生，不要手改）。
; 用法：lli particles.ll [格數=60] [n=600] [cpu=20]。主機函式庫沒有整張畫面送出的介面，畫面只留在記憶體。

declare i32 @atoi(ptr)
declare i32 @SDL_GetTicks()
declare ptr @malloc(i32)
declare i32 @printf(ptr, ...)

@.s1 = private constant [120 x i8] c"PERF particles frames=%d n=%d warm_ms=%d steady_ms=%d ms_per_frame=%.3f cpu_ms_per_frame=%.4f raster=llvm backend=wasm\0A\00"
@.s2 = private constant [48 x i8] c"RESULT particles pass=%d fail=%d checksum=%08x\0A\00"
@tex = private constant [256 x i32] [i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 16, i32 24, i32 24, i32 16, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 33, i32 57, i32 74, i32 82, i32 82, i32 74, i32 57, i32 33, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 8, i32 49, i32 82, i32 107, i32 123, i32 132, i32 132, i32 123, i32 107, i32 82, i32 49, i32 8, i32 0, i32 0, i32 0, i32 0, i32 49, i32 90, i32 123, i32 148, i32 165, i32 173, i32 173, i32 165, i32 148, i32 123, i32 90, i32 49, i32 0, i32 0, i32 0, i32 33, i32 82, i32 123, i32 156, i32 181, i32 198, i32 206, i32 206, i32 198, i32 181, i32 156, i32 123, i32 82, i32 33, i32 0, i32 0, i32 57, i32 107, i32 148, i32 181, i32 206, i32 222, i32 231, i32 231, i32 222, i32 206, i32 181, i32 148, i32 107, i32 57, i32 0, i32 16, i32 74, i32 123, i32 165, i32 198, i32 222, i32 239, i32 247, i32 247, i32 239, i32 222, i32 198, i32 165, i32 123, i32 74, i32 16, i32 24, i32 82, i32 132, i32 173, i32 206, i32 231, i32 247, i32 255, i32 255, i32 247, i32 231, i32 206, i32 173, i32 132, i32 82, i32 24, i32 24, i32 82, i32 132, i32 173, i32 206, i32 231, i32 247, i32 255, i32 255, i32 247, i32 231, i32 206, i32 173, i32 132, i32 82, i32 24, i32 16, i32 74, i32 123, i32 165, i32 198, i32 222, i32 239, i32 247, i32 247, i32 239, i32 222, i32 198, i32 165, i32 123, i32 74, i32 16, i32 0, i32 57, i32 107, i32 148, i32 181, i32 206, i32 222, i32 231, i32 231, i32 222, i32 206, i32 181, i32 148, i32 107, i32 57, i32 0, i32 0, i32 33, i32 82, i32 123, i32 156, i32 181, i32 198, i32 206, i32 206, i32 198, i32 181, i32 156, i32 123, i32 82, i32 33, i32 0, i32 0, i32 0, i32 49, i32 90, i32 123, i32 148, i32 165, i32 173, i32 173, i32 165, i32 148, i32 123, i32 90, i32 49, i32 0, i32 0, i32 0, i32 0, i32 8, i32 49, i32 82, i32 107, i32 123, i32 132, i32 132, i32 123, i32 107, i32 82, i32 49, i32 8, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 33, i32 57, i32 74, i32 82, i32 82, i32 74, i32 57, i32 33, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0, i32 16, i32 24, i32 24, i32 16, i32 0, i32 0, i32 0, i32 0, i32 0, i32 0]
@tint = private constant [3 x i32] [i32 16748592, i32 16769120, i32 4227327]
@quv = private constant [12 x i32] [i32 0, i32 0, i32 1, i32 0, i32 1, i32 1, i32 0, i32 0, i32 1, i32 1, i32 0, i32 1]
@px = global [2000 x double] zeroinitializer
@py = global [2000 x double] zeroinitializer
@vx = global [2000 x double] zeroinitializer
@vy = global [2000 x double] zeroinitializer
@life = global [2000 x i32] zeroinitializer
@maxl = global [2000 x i32] zeroinitializer
@vf = global [48000 x float] zeroinitializer
@vc = global [2000 x i32] zeroinitializer
@seed = global i32 0
@n = global i32 0
@fb = global ptr null

define i32 @rnd() {
entry:
  %t1 = load i32, ptr @seed
  %t2 = mul i32 %t1, 1103515245
  %t3 = add i32 %t2, 12345
  store i32 %t3, ptr @seed
  %t4 = lshr i32 %t3, 16
  %t5 = and i32 %t4, 32767
  ret i32 %t5
}

define void @spawn(i32 %i) {
entry:
  %t1 = getelementptr double, ptr @px, i32 %i
  store double 0x4074000000000000, ptr %t1
  %t2 = getelementptr double, ptr @py, i32 %i
  store double 0x4076800000000000, ptr %t2
  %t3 = call i32 @rnd()
  %t4 = sub i32 %t3, 16384
  %t5 = sitofp i32 %t4 to double
  %t6 = fdiv double %t5, 0x40B0000000000000
  %t7 = getelementptr double, ptr @vx, i32 %i
  store double %t6, ptr %t7
  %t8 = call i32 @rnd()
  %t9 = sitofp i32 %t8 to double
  %t10 = fdiv double %t9, 0x40E0000000000000
  %t11 = fmul double %t10, 0x4018000000000000
  %t12 = fadd double %t11, 0x4000000000000000
  %t13 = fsub double 0x8000000000000000, %t12
  %t14 = getelementptr double, ptr @vy, i32 %i
  store double %t13, ptr %t14
  %t15 = call i32 @rnd()
  %t16 = srem i32 %t15, 60
  %t17 = add i32 %t16, 30
  %t18 = getelementptr i32, ptr @life, i32 %i
  store i32 %t17, ptr %t18
  %t19 = getelementptr i32, ptr @maxl, i32 %i
  store i32 %t17, ptr %t19
  ret void
}

define void @reset() {
entry:
  %a1 = alloca i32
  store i32 12345, ptr @seed
  store i32 0, ptr %a1
  %t1 = load i32, ptr @n
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t2 = load i32, ptr %a1
  %t3 = icmp slt i32 %t2, %t1
  br i1 %t3, label %lb2, label %le3
lb2:
  %t4 = load i32, ptr %a1
  call void @spawn(i32 %t4)
  %t5 = load i32, ptr %a1
  %t6 = add i32 %t5, 1
  store i32 %t6, ptr %a1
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
  %t1 = load i32, ptr @n
  store i32 0, ptr %a2
  br label %lc1
lc1:
  %t2 = load i32, ptr %a2
  %t3 = icmp slt i32 %t2, %t1
  br i1 %t3, label %lb2, label %le3
lb2:
  %t4 = load i32, ptr %a2
  %t5 = getelementptr double, ptr @px, i32 %t4
  %t6 = load double, ptr %t5
  %t7 = load i32, ptr %a2
  %t8 = getelementptr double, ptr @vx, i32 %t7
  %t9 = load double, ptr %t8
  %t10 = fadd double %t6, %t9
  %t11 = load i32, ptr %a2
  %t12 = getelementptr double, ptr @px, i32 %t11
  store double %t10, ptr %t12
  %t13 = load i32, ptr %a2
  %t14 = getelementptr double, ptr @py, i32 %t13
  %t15 = load double, ptr %t14
  %t16 = load i32, ptr %a2
  %t17 = getelementptr double, ptr @vy, i32 %t16
  %t18 = load double, ptr %t17
  %t19 = fadd double %t15, %t18
  %t20 = load i32, ptr %a2
  %t21 = getelementptr double, ptr @py, i32 %t20
  store double %t19, ptr %t21
  %t22 = load i32, ptr %a2
  %t23 = getelementptr double, ptr @vy, i32 %t22
  %t24 = load double, ptr %t23
  %t25 = fadd double %t24, 0x3FC3333333333333
  %t26 = load i32, ptr %a2
  %t27 = getelementptr double, ptr @vy, i32 %t26
  store double %t25, ptr %t27
  %t28 = load i32, ptr %a2
  %t29 = getelementptr i32, ptr @life, i32 %t28
  %t30 = load i32, ptr %t29
  %t31 = sub i32 %t30, 1
  %t32 = load i32, ptr %a2
  %t33 = getelementptr i32, ptr @life, i32 %t32
  store i32 %t31, ptr %t33
  %t34 = load i32, ptr %a2
  %t35 = getelementptr i32, ptr @life, i32 %t34
  %t36 = load i32, ptr %t35
  %t37 = icmp sle i32 %t36, 0
  br i1 %t37, label %then4, label %endif5
then4:
  %t38 = load i32, ptr %a2
  call void @spawn(i32 %t38)
  br label %endif5
endif5:
  %t39 = load i32, ptr %a2
  %t40 = getelementptr double, ptr @px, i32 %t39
  %t41 = load double, ptr %t40
  %t42 = load i32, ptr %a2
  %t43 = getelementptr double, ptr @py, i32 %t42
  %t44 = load double, ptr %t43
  %t45 = load i32, ptr %a2
  %t46 = getelementptr i32, ptr @life, i32 %t45
  %t47 = load i32, ptr %t46
  %t48 = mul i32 %t47, 255
  %t49 = load i32, ptr %a2
  %t50 = getelementptr i32, ptr @maxl, i32 %t49
  %t51 = load i32, ptr %t50
  %t52 = sdiv i32 %t48, %t51
  %t53 = shl i32 %t52, 24
  %t54 = load i32, ptr %a2
  %t55 = srem i32 %t54, 3
  %t56 = getelementptr i32, ptr @tint, i32 %t55
  %t57 = load i32, ptr %t56
  %t58 = or i32 %t53, %t57
  %t59 = load i32, ptr %a2
  %t60 = getelementptr i32, ptr @vc, i32 %t59
  store i32 %t58, ptr %t60
  store i32 0, ptr %a3
  br label %lc6
lc6:
  %t61 = load i32, ptr %a3
  %t62 = icmp slt i32 %t61, 6
  br i1 %t62, label %lb7, label %le8
lb7:
  %t63 = load i32, ptr %a3
  %t64 = mul i32 %t63, 2
  %t65 = getelementptr i32, ptr @quv, i32 %t64
  %t66 = load i32, ptr %t65
  %t67 = load i32, ptr %a3
  %t68 = mul i32 %t67, 2
  %t69 = add i32 %t68, 1
  %t70 = getelementptr i32, ptr @quv, i32 %t69
  %t71 = load i32, ptr %t70
  %t72 = load i32, ptr %a2
  %t73 = mul i32 %t72, 6
  %t74 = load i32, ptr %a3
  %t75 = add i32 %t73, %t74
  %t76 = mul i32 %t75, 4
  %t77 = mul i32 %t66, 16
  %t78 = sub i32 %t77, 8
  %t79 = sitofp i32 %t78 to double
  %t80 = fadd double %t41, %t79
  %t81 = fptrunc double %t80 to float
  %t82 = getelementptr float, ptr @vf, i32 %t76
  store float %t81, ptr %t82
  %t83 = mul i32 %t71, 16
  %t84 = sub i32 %t83, 8
  %t85 = sitofp i32 %t84 to double
  %t86 = fadd double %t44, %t85
  %t87 = fptrunc double %t86 to float
  %t88 = add i32 %t76, 1
  %t89 = getelementptr float, ptr @vf, i32 %t88
  store float %t87, ptr %t89
  %t90 = sitofp i32 %t66 to float
  %t91 = add i32 %t76, 2
  %t92 = getelementptr float, ptr @vf, i32 %t91
  store float %t90, ptr %t92
  %t93 = sitofp i32 %t71 to float
  %t94 = add i32 %t76, 3
  %t95 = getelementptr float, ptr @vf, i32 %t94
  store float %t93, ptr %t95
  %t96 = load i32, ptr %a3
  %t97 = add i32 %t96, 1
  store i32 %t97, ptr %a3
  br label %lc6
le8:
  %t98 = fmul double %t41, 0x4030000000000000
  %t99 = fptosi double %t98 to i32
  %t100 = fmul double %t44, 0x4030000000000000
  %t101 = fptosi double %t100 to i32
  %t102 = load i32, ptr %a1
  %t103 = xor i32 %t102, %t99
  %t104 = mul i32 %t103, 16777619
  store i32 %t104, ptr %a1
  %t105 = load i32, ptr %a1
  %t106 = xor i32 %t105, %t101
  %t107 = mul i32 %t106, 16777619
  store i32 %t107, ptr %a1
  %t108 = load i32, ptr %a1
  %t109 = xor i32 %t108, %t52
  %t110 = mul i32 %t109, 16777619
  store i32 %t110, ptr %a1
  %t111 = load i32, ptr %a2
  %t112 = add i32 %t111, 1
  store i32 %t112, ptr %a2
  br label %lc1
le3:
  %t113 = load i32, ptr %a1
  ret i32 %t113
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
  %t2 = load i32, ptr @n
  %t3 = mul i32 %t2, 6
  store i32 0, ptr %a1
  br label %lc1
lc1:
  %t4 = load i32, ptr %a1
  %t5 = icmp slt i32 %t4, %t3
  br i1 %t5, label %lb2, label %le3
lb2:
  %t6 = load i32, ptr %a1
  %t7 = mul i32 %t6, 4
  %t8 = getelementptr float, ptr @vf, i32 %t7
  %t9 = load float, ptr %t8
  %t10 = add i32 %t7, 1
  %t11 = getelementptr float, ptr @vf, i32 %t10
  %t12 = load float, ptr %t11
  %t13 = add i32 %t7, 4
  %t14 = getelementptr float, ptr @vf, i32 %t13
  %t15 = load float, ptr %t14
  %t16 = add i32 %t7, 5
  %t17 = getelementptr float, ptr @vf, i32 %t16
  %t18 = load float, ptr %t17
  %t19 = add i32 %t7, 8
  %t20 = getelementptr float, ptr @vf, i32 %t19
  %t21 = load float, ptr %t20
  %t22 = add i32 %t7, 9
  %t23 = getelementptr float, ptr @vf, i32 %t22
  %t24 = load float, ptr %t23
  %t25 = add i32 %t7, 2
  %t26 = getelementptr float, ptr @vf, i32 %t25
  %t27 = load float, ptr %t26
  %t28 = add i32 %t7, 3
  %t29 = getelementptr float, ptr @vf, i32 %t28
  %t30 = load float, ptr %t29
  %t31 = add i32 %t7, 6
  %t32 = getelementptr float, ptr @vf, i32 %t31
  %t33 = load float, ptr %t32
  %t34 = add i32 %t7, 7
  %t35 = getelementptr float, ptr @vf, i32 %t34
  %t36 = load float, ptr %t35
  %t37 = add i32 %t7, 10
  %t38 = getelementptr float, ptr @vf, i32 %t37
  %t39 = load float, ptr %t38
  %t40 = add i32 %t7, 11
  %t41 = getelementptr float, ptr @vf, i32 %t40
  %t42 = load float, ptr %t41
  %t43 = fsub float %t15, %t9
  %t44 = fsub float %t24, %t12
  %t45 = fmul float %t43, %t44
  %t46 = fsub float %t18, %t12
  %t47 = fsub float %t21, %t9
  %t48 = fmul float %t46, %t47
  %t49 = fsub float %t45, %t48
  %t50 = fcmp one float %t49, 0x0000000000000000
  br i1 %t50, label %then4, label %endif5
then4:
  %t51 = fcmp olt float %t9, %t15
  %t52 = select i1 %t51, float %t9, float %t15
  %t53 = fcmp olt float %t52, %t21
  %t54 = select i1 %t53, float %t52, float %t21
  %t55 = fptosi float %t54 to i32
  %t56 = icmp slt i32 %t55, 0
  %t57 = select i1 %t56, i32 0, i32 %t55
  %t58 = icmp sgt i32 %t57, 640
  %t59 = select i1 %t58, i32 640, i32 %t57
  store i32 %t59, ptr %a4
  %t60 = fcmp ogt float %t9, %t15
  %t61 = select i1 %t60, float %t9, float %t15
  %t62 = fcmp ogt float %t61, %t21
  %t63 = select i1 %t62, float %t61, float %t21
  %t64 = fptosi float %t63 to i32
  %t65 = add i32 %t64, 1
  %t66 = icmp slt i32 %t65, 0
  %t67 = select i1 %t66, i32 0, i32 %t65
  %t68 = icmp sgt i32 %t67, 640
  %t69 = select i1 %t68, i32 640, i32 %t67
  store i32 %t69, ptr %a5
  %t70 = fcmp olt float %t12, %t18
  %t71 = select i1 %t70, float %t12, float %t18
  %t72 = fcmp olt float %t71, %t24
  %t73 = select i1 %t72, float %t71, float %t24
  %t74 = fptosi float %t73 to i32
  %t75 = icmp slt i32 %t74, 0
  %t76 = select i1 %t75, i32 0, i32 %t74
  %t77 = icmp sgt i32 %t76, 480
  %t78 = select i1 %t77, i32 480, i32 %t76
  store i32 %t78, ptr %a6
  %t79 = fcmp ogt float %t12, %t18
  %t80 = select i1 %t79, float %t12, float %t18
  %t81 = fcmp ogt float %t80, %t24
  %t82 = select i1 %t81, float %t80, float %t24
  %t83 = fptosi float %t82 to i32
  %t84 = add i32 %t83, 1
  %t85 = icmp slt i32 %t84, 0
  %t86 = select i1 %t85, i32 0, i32 %t84
  %t87 = icmp sgt i32 %t86, 480
  %t88 = select i1 %t87, i32 480, i32 %t86
  store i32 %t88, ptr %a7
  %t89 = fdiv float 0x3FF0000000000000, %t49
  %t90 = fsub float %t18, %t24
  %t91 = fmul float %t90, %t89
  %t92 = fsub float %t24, %t12
  %t93 = fmul float %t92, %t89
  %t94 = load i32, ptr %a1
  %t95 = sdiv i32 %t94, 6
  %t96 = getelementptr i32, ptr @vc, i32 %t95
  %t97 = load i32, ptr %t96
  %t98 = lshr i32 %t97, 24
  %t99 = ashr i32 %t97, 16
  %t100 = and i32 %t99, 255
  %t101 = ashr i32 %t97, 8
  %t102 = and i32 %t101, 255
  %t103 = and i32 %t97, 255
  %t104 = load i32, ptr %a6
  %t105 = load i32, ptr %a7
  store i32 %t104, ptr %a3
  br label %lc6
lc6:
  %t106 = load i32, ptr %a3
  %t107 = icmp slt i32 %t106, %t105
  br i1 %t107, label %lb7, label %le8
lb7:
  %t108 = load i32, ptr %a3
  %t109 = sitofp i32 %t108 to float
  %t110 = fadd float %t109, 0x3FE0000000000000
  %t111 = load i32, ptr %a4
  %t112 = sitofp i32 %t111 to float
  %t113 = fadd float %t112, 0x3FE0000000000000
  %t114 = fsub float %t15, %t113
  %t115 = fsub float %t24, %t110
  %t116 = fmul float %t114, %t115
  %t117 = fsub float %t18, %t110
  %t118 = fsub float %t21, %t113
  %t119 = fmul float %t117, %t118
  %t120 = fsub float %t116, %t119
  %t121 = fmul float %t120, %t89
  store float %t121, ptr %a8
  %t122 = fsub float %t21, %t113
  %t123 = fsub float %t12, %t110
  %t124 = fmul float %t122, %t123
  %t125 = fsub float %t24, %t110
  %t126 = fsub float %t9, %t113
  %t127 = fmul float %t125, %t126
  %t128 = fsub float %t124, %t127
  %t129 = fmul float %t128, %t89
  store float %t129, ptr %a9
  %t130 = load i32, ptr %a3
  %t131 = mul i32 %t130, 640
  %t132 = load i32, ptr %a4
  %t133 = load i32, ptr %a5
  store i32 %t132, ptr %a2
  br label %lc9
lc9:
  %t134 = load i32, ptr %a2
  %t135 = icmp slt i32 %t134, %t133
  br i1 %t135, label %lb10, label %le11
lb10:
  %t136 = load float, ptr %a8
  %t137 = load float, ptr %a9
  %t138 = fsub float 0x3FF0000000000000, %t136
  %t139 = fsub float %t138, %t137
  %t140 = fcmp oge float %t136, 0x0000000000000000
  %t141 = fcmp oge float %t137, 0x0000000000000000
  %t142 = and i1 %t140, %t141
  %t143 = fcmp oge float %t139, 0x0000000000000000
  %t144 = and i1 %t142, %t143
  br i1 %t144, label %then12, label %endif13
then12:
  %t145 = fmul float %t136, %t27
  %t146 = fmul float %t137, %t33
  %t147 = fadd float %t145, %t146
  %t148 = fmul float %t139, %t39
  %t149 = fadd float %t147, %t148
  %t150 = fmul float %t136, %t30
  %t151 = fmul float %t137, %t36
  %t152 = fadd float %t150, %t151
  %t153 = fmul float %t139, %t42
  %t154 = fadd float %t152, %t153
  %t155 = fmul float %t154, 0x4030000000000000
  %t156 = fptosi float %t155 to i32
  %t157 = and i32 %t156, 15
  %t158 = shl i32 %t157, 4
  %t159 = fmul float %t149, 0x4030000000000000
  %t160 = fptosi float %t159 to i32
  %t161 = and i32 %t160, 15
  %t162 = or i32 %t158, %t161
  %t163 = getelementptr i32, ptr @tex, i32 %t162
  %t164 = load i32, ptr %t163
  %t165 = mul i32 %t164, %t98
  %t166 = ashr i32 %t165, 8
  %t167 = mul i32 %t100, %t166
  %t168 = ashr i32 %t167, 8
  %t169 = mul i32 %t102, %t166
  %t170 = ashr i32 %t169, 8
  %t171 = mul i32 %t103, %t166
  %t172 = ashr i32 %t171, 8
  %t173 = load i32, ptr %a2
  %t174 = add i32 %t131, %t173
  %t175 = getelementptr i16, ptr %t1, i32 %t174
  %t176 = load i16, ptr %t175
  %t177 = zext i16 %t176 to i32
  %t178 = ashr i32 %t177, 11
  %t179 = and i32 %t178, 31
  %t180 = ashr i32 %t168, 3
  %t181 = add i32 %t179, %t180
  %t182 = ashr i32 %t177, 5
  %t183 = and i32 %t182, 63
  %t184 = ashr i32 %t170, 2
  %t185 = add i32 %t183, %t184
  %t186 = and i32 %t177, 31
  %t187 = ashr i32 %t172, 3
  %t188 = add i32 %t186, %t187
  %t189 = icmp sgt i32 %t181, 31
  %t190 = select i1 %t189, i32 31, i32 %t181
  %t191 = icmp sgt i32 %t185, 63
  %t192 = select i1 %t191, i32 63, i32 %t185
  %t193 = icmp sgt i32 %t188, 31
  %t194 = select i1 %t193, i32 31, i32 %t188
  %t195 = shl i32 %t190, 11
  %t196 = shl i32 %t192, 5
  %t197 = or i32 %t195, %t196
  %t198 = or i32 %t197, %t194
  %t199 = trunc i32 %t198 to i16
  %t200 = getelementptr i16, ptr %t1, i32 %t174
  store i16 %t199, ptr %t200
  br label %endif13
endif13:
  %t201 = load float, ptr %a8
  %t202 = fadd float %t201, %t91
  store float %t202, ptr %a8
  %t203 = load float, ptr %a9
  %t204 = fadd float %t203, %t93
  store float %t204, ptr %a9
  %t205 = load i32, ptr %a2
  %t206 = add i32 %t205, 1
  store i32 %t206, ptr %a2
  br label %lc9
le11:
  %t207 = load i32, ptr %a3
  %t208 = add i32 %t207, 1
  store i32 %t208, ptr %a3
  br label %lc6
le8:
  br label %endif5
endif5:
  %t209 = load i32, ptr %a1
  %t210 = add i32 %t209, 3
  store i32 %t210, ptr %a1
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
  store i32 20, ptr %a3
  store i32 0, ptr %a4
  store i32 600, ptr @n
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
  %t14 = getelementptr i8, ptr %t5, i32 1
  %t15 = load i8, ptr %t14
  %t16 = sext i8 %t15 to i32
  %t17 = icmp eq i32 %t16, 61
  br i1 %t17, label %then8, label %endif9
then8:
  %t18 = getelementptr i8, ptr %t5, i32 2
  %t19 = call i32 @atoi(ptr %t18)
  store i32 %t19, ptr @n
  br label %endif9
endif9:
  br label %endif7
endif7:
  %t20 = icmp eq i32 %t8, 99
  br i1 %t20, label %then10, label %endif11
then10:
  %t21 = getelementptr i8, ptr %t5, i32 4
  %t22 = call i32 @atoi(ptr %t21)
  store i32 %t22, ptr %a3
  br label %endif11
endif11:
  %t23 = load i32, ptr %a5
  %t24 = add i32 %t23, 1
  store i32 %t24, ptr %a5
  br label %lc1
le3:
  %t25 = load i32, ptr %a1
  %t26 = icmp slt i32 %t25, 1
  br i1 %t26, label %then12, label %endif13
then12:
  store i32 1, ptr %a1
  br label %endif13
endif13:
  %t27 = load i32, ptr %a1
  %t28 = load i32, ptr %a2
  %t29 = icmp sge i32 %t28, %t27
  br i1 %t29, label %then14, label %endif15
then14:
  store i32 0, ptr %a2
  br label %endif15
endif15:
  %t30 = load i32, ptr @n
  %t31 = icmp slt i32 %t30, 1
  br i1 %t31, label %then16, label %endif17
then16:
  store i32 1, ptr @n
  br label %endif17
endif17:
  %t32 = load i32, ptr @n
  %t33 = icmp sgt i32 %t32, 2000
  br i1 %t33, label %then18, label %endif19
then18:
  store i32 2000, ptr @n
  br label %endif19
endif19:
  %t34 = call ptr @malloc(i32 614400)
  store ptr %t34, ptr @fb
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
  %t35 = call i32 @SDL_GetTicks()
  store i32 %t35, ptr %a8
  %t36 = load i32, ptr %a8
  store i32 %t36, ptr %a9
  %t37 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc20
lc20:
  %t38 = load i32, ptr %a13
  %t39 = icmp slt i32 %t38, %t37
  br i1 %t39, label %lb21, label %le22
lb21:
  %t40 = load i32, ptr %a13
  %t41 = load i32, ptr %a2
  %t42 = icmp eq i32 %t40, %t41
  br i1 %t42, label %then23, label %endif24
then23:
  %t43 = call i32 @SDL_GetTicks()
  store i32 %t43, ptr %a9
  br label %endif24
endif24:
  %t44 = load i32, ptr %a6
  %t45 = call i32 @update(i32 %t44)
  store i32 %t45, ptr %a6
  call void @clear()
  call void @raster()
  %t46 = load i32, ptr %a13
  %t47 = add i32 %t46, 1
  store i32 %t47, ptr %a13
  br label %lc20
le22:
  %t48 = call i32 @SDL_GetTicks()
  store i32 %t48, ptr %a10
  %t49 = load i32, ptr %a3
  store i32 0, ptr %a14
  br label %lc25
lc25:
  %t50 = load i32, ptr %a14
  %t51 = icmp slt i32 %t50, %t49
  br i1 %t51, label %lb26, label %le27
lb26:
  call void @reset()
  store i32 -2128831035, ptr %a7
  %t52 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc28
lc28:
  %t53 = load i32, ptr %a13
  %t54 = icmp slt i32 %t53, %t52
  br i1 %t54, label %lb29, label %le30
lb29:
  %t55 = load i32, ptr %a7
  %t56 = call i32 @update(i32 %t55)
  store i32 %t56, ptr %a7
  %t57 = load i32, ptr %a13
  %t58 = add i32 %t57, 1
  store i32 %t58, ptr %a13
  br label %lc28
le30:
  %t59 = load i32, ptr %a7
  %t60 = load i32, ptr %a6
  %t61 = icmp ne i32 %t59, %t60
  br i1 %t61, label %then31, label %endif32
then31:
  store i32 1, ptr %a12
  br label %endif32
endif32:
  %t62 = load i32, ptr %a14
  %t63 = add i32 %t62, 1
  store i32 %t63, ptr %a14
  br label %lc25
le27:
  %t64 = call i32 @SDL_GetTicks()
  store i32 %t64, ptr %a4
  %t65 = load i32, ptr %a3
  store i32 0, ptr %a14
  br label %lc33
lc33:
  %t66 = load i32, ptr %a14
  %t67 = icmp slt i32 %t66, %t65
  br i1 %t67, label %lb34, label %le35
lb34:
  call void @reset()
  store i32 -2128831035, ptr %a7
  %t68 = load i32, ptr %a1
  store i32 0, ptr %a13
  br label %lc36
lc36:
  %t69 = load i32, ptr %a13
  %t70 = icmp slt i32 %t69, %t68
  br i1 %t70, label %lb37, label %le38
lb37:
  %t71 = load i32, ptr %a7
  %t72 = call i32 @update(i32 %t71)
  store i32 %t72, ptr %a7
  %t73 = load i32, ptr %a13
  %t74 = add i32 %t73, 1
  store i32 %t74, ptr %a13
  br label %lc36
le38:
  %t75 = load i32, ptr %a7
  %t76 = load i32, ptr %a6
  %t77 = icmp ne i32 %t75, %t76
  br i1 %t77, label %then39, label %endif40
then39:
  store i32 1, ptr %a12
  br label %endif40
endif40:
  %t78 = load i32, ptr %a14
  %t79 = add i32 %t78, 1
  store i32 %t79, ptr %a14
  br label %lc33
le35:
  %t80 = call i32 @SDL_GetTicks()
  store i32 %t80, ptr %a11
  %t81 = load i32, ptr %a9
  %t82 = load i32, ptr %a10
  %t83 = sub i32 %t82, %t81
  %t84 = sitofp i32 %t83 to double
  %t85 = load i32, ptr %a2
  %t86 = load i32, ptr %a1
  %t87 = sub i32 %t86, %t85
  %t88 = sitofp i32 %t87 to double
  %t89 = fdiv double %t84, %t88
  %t90 = load i32, ptr %a1
  %t91 = load i32, ptr %a3
  %t92 = mul i32 %t91, %t90
  %t93 = sitofp i32 %t92 to double
  %t94 = fcmp ogt double %t93, 0x0000000000000000
  %t95 = load i32, ptr %a4
  %t96 = load i32, ptr %a11
  %t97 = sub i32 %t96, %t95
  %t98 = sitofp i32 %t97 to double
  %t99 = fdiv double %t98, %t93
  %t100 = select i1 %t94, double %t99, double 0x0000000000000000
  %t101 = load i32, ptr %a1
  %t102 = load i32, ptr @n
  %t103 = load i32, ptr %a8
  %t104 = load i32, ptr %a9
  %t105 = sub i32 %t104, %t103
  %t106 = load i32, ptr %a9
  %t107 = load i32, ptr %a10
  %t108 = sub i32 %t107, %t106
  %t109 = call i32 (ptr, ...) @printf(ptr @.s1, i32 %t101, i32 %t102, i32 %t105, i32 %t108, double %t89, double %t100)
  %t110 = load i32, ptr %a12
  %t111 = xor i32 %t110, 1
  %t112 = load i32, ptr %a12
  %t113 = load i32, ptr %a6
  %t114 = call i32 (ptr, ...) @printf(ptr @.s2, i32 %t111, i32 %t112, i32 %t113)
  %t115 = load i32, ptr %a12
  ret i32 %t115
}
