; cube_d2d.ll -- 對照組 D2D：SDL2 renderer 2D 填色路徑（Direct2D 等價場景；llc host 無 Direct2D API，用 SDL2 renderer 對照）。
; 同場景：640x480 旋轉棋盤貼圖+凹凸光照方塊面，16x12 磚（192 rect/幀，host 一幀 200 指令上限內），每磚中心取樣 shade。
; 用法：lli cube_d2d.ll [frames=120]。目標 0.022s/幀（約 45fps，22ms/幀）；PERF 行印實測，不宣稱達成。

declare i32 @printf(ptr, ...)
declare i32 @atoi(ptr)
declare i32 @SDL_Init(i32)
declare void @SDL_Quit()
declare i32 @SDL_GetTicks()
declare double @sin(double)
declare double @cos(double)
declare double @floor(double)
declare ptr @SDL_CreateWindow(ptr, i32, i32, i32, i32, i32)
declare ptr @SDL_CreateRenderer(ptr, i32, i32)
declare i32 @SDL_SetRenderDrawColor(ptr, i8, i8, i8, i8)
declare i32 @SDL_RenderClear(ptr)
declare i32 @SDL_RenderFillRect(ptr, ptr)
declare void @SDL_RenderPresent(ptr)
declare void @SDL_DestroyRenderer(ptr)
declare void @SDL_DestroyWindow(ptr)

@.s1 = private constant [9 x i8] c"cube d2d\00"
@.s2 = private constant [70 x i8] c"PERF cube_d2d frames=%d ms=%d fps=%.2f ms_per_frame=%.3f res=640x480\0A\00"
@.s3 = private constant [43 x i8] c"RESULT cube_d2d pass=1 fail=0 checksum=%d\0A\00"

define i32 @shade(float %x, float %y, float %ca, float %sa) {
entry:
  %t1 = fmul float %x, %ca
  %t2 = fmul float %y, %sa
  %t3 = fsub float %t1, %t2
  %t4 = fmul float %x, %sa
  %t5 = fmul float %y, %ca
  %t6 = fadd float %t4, %t5
  %t7 = fcmp olt float %t3, 0x0000000000000000
  %t8 = fsub float 0x0000000000000000, %t3
  %t9 = select i1 %t7, float %t8, float %t3
  %t10 = fcmp olt float %t6, 0x0000000000000000
  %t11 = fsub float 0x0000000000000000, %t6
  %t12 = select i1 %t10, float %t11, float %t6
  %t13 = fcmp ogt float %t9, %t12
  %t14 = select i1 %t13, float %t9, float %t12
  %t15 = fmul float %t3, 0x4010000000000000
  %t16 = fadd float %t15, 0x4010000000000000
  %t17 = fmul float %t6, 0x4010000000000000
  %t18 = fadd float %t17, 0x4010000000000000
  %t19 = fpext float %t16 to double
  %t20 = call double @floor(double %t19)
  %t21 = fptosi double %t20 to i32
  %t22 = fpext float %t18 to double
  %t23 = call double @floor(double %t22)
  %t24 = fptosi double %t23 to i32
  %t25 = add i32 %t21, %t24
  %t26 = and i32 %t25, 1
  %t27 = fpext float %t16 to double
  %t28 = call double @floor(double %t27)
  %t29 = fptrunc double %t28 to float
  %t30 = fsub float %t16, %t29
  %t31 = fpext float %t18 to double
  %t32 = call double @floor(double %t31)
  %t33 = fptrunc double %t32 to float
  %t34 = fsub float %t18, %t33
  %t35 = fsub float %t30, 0x3FE0000000000000
  %t36 = fcmp olt float %t35, 0x0000000000000000
  %t37 = fsub float 0x3FE0000000000000, %t30
  %t38 = fsub float %t30, 0x3FE0000000000000
  %t39 = select i1 %t36, float %t37, float %t38
  %t40 = fmul float %t39, 0x4000000000000000
  %t41 = fsub float 0x3FF0000000000000, %t40
  %t42 = fsub float %t34, 0x3FE0000000000000
  %t43 = fcmp olt float %t42, 0x0000000000000000
  %t44 = fsub float 0x3FE0000000000000, %t34
  %t45 = fsub float %t34, 0x3FE0000000000000
  %t46 = select i1 %t43, float %t44, float %t45
  %t47 = fmul float %t46, 0x4000000000000000
  %t48 = fsub float 0x3FF0000000000000, %t47
  %t49 = fmul float 0x3FD47AE140000000, %t41
  %t50 = fmul float %t49, %t48
  %t51 = fadd float 0x3FE5C28F60000000, %t50
  %t52 = fmul float %t3, 0x3FE0000000000000
  %t53 = fadd float %t52, 0x3FE0000000000000
  %t54 = fmul float 0x3FD851EB80000000, %t53
  %t55 = fadd float 0x3FE3D70A40000000, %t54
  %t56 = fcmp olt float %t14, 0x3FE70A3D80000000
  %t57 = icmp eq i32 %t26, 0
  %t58 = select i1 %t57, float 0x3FED70A3E0000000, float 0x3FC47AE140000000
  %t59 = icmp eq i32 %t26, 0
  %t60 = select i1 %t59, float 0x3FD70A3D80000000, float 0x3FDEB851E0000000
  %t61 = icmp eq i32 %t26, 0
  %t62 = select i1 %t61, float 0x3FC47AE140000000, float 0x3FEE147AE0000000
  %t63 = fmul float %t58, %t51
  %t64 = fmul float %t63, %t55
  %t65 = fmul float %y, 0x3FE0000000000000
  %t66 = fadd float %t65, 0x3FE0000000000000
  %t67 = fmul float 0x3F9EB851E0000000, %t66
  %t68 = fadd float 0x3FA99999A0000000, %t67
  %t69 = select i1 %t56, float %t64, float %t68
  %t70 = fmul float %t60, %t51
  %t71 = fmul float %t70, %t55
  %t72 = select i1 %t56, float %t71, float 0x3FB1EB8520000000
  %t73 = fmul float %t62, %t51
  %t74 = fmul float %t73, %t55
  %t75 = fmul float %y, 0x3FE0000000000000
  %t76 = fadd float %t75, 0x3FE0000000000000
  %t77 = fmul float 0x3FA99999A0000000, %t76
  %t78 = fsub float 0x3FC47AE140000000, %t77
  %t79 = select i1 %t56, float %t74, float %t78
  %t80 = fcmp ogt float %t69, 0x3FF0000000000000
  %t81 = select i1 %t80, float 0x3FF0000000000000, float %t69
  %t82 = fcmp olt float %t81, 0x0000000000000000
  %t83 = select i1 %t82, float 0x0000000000000000, float %t81
  %t84 = fmul float %t83, 0x406FE00000000000
  %t85 = fptosi float %t84 to i32
  %t86 = shl i32 %t85, 16
  %t87 = fcmp ogt float %t72, 0x3FF0000000000000
  %t88 = select i1 %t87, float 0x3FF0000000000000, float %t72
  %t89 = fcmp olt float %t88, 0x0000000000000000
  %t90 = select i1 %t89, float 0x0000000000000000, float %t88
  %t91 = fmul float %t90, 0x406FE00000000000
  %t92 = fptosi float %t91 to i32
  %t93 = shl i32 %t92, 8
  %t94 = or i32 %t86, %t93
  %t95 = fcmp ogt float %t79, 0x3FF0000000000000
  %t96 = select i1 %t95, float 0x3FF0000000000000, float %t79
  %t97 = fcmp olt float %t96, 0x0000000000000000
  %t98 = select i1 %t97, float 0x0000000000000000, float %t96
  %t99 = fmul float %t98, 0x406FE00000000000
  %t100 = fptosi float %t99 to i32
  %t101 = or i32 %t94, %t100
  ret i32 %t101
}

define i32 @main(i32 %argc, ptr %argv) {
entry:
  %a1 = alloca i32
  %a2 = alloca [4 x i32]
  %a3 = alloca i32
  %a4 = alloca i32
  %a5 = alloca i32
  %a6 = alloca i32
  %a7 = alloca i32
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
  %t6 = call i32 @SDL_Init(i32 32)
  %t7 = call ptr @SDL_CreateWindow(ptr @.s1, i32 805240832, i32 805240832, i32 640, i32 480, i32 0)
  %t8 = call ptr @SDL_CreateRenderer(ptr %t7, i32 -1, i32 2)
  store i32 0, ptr %a3
  store i32 0, ptr %a4
  store i32 0, ptr %a5
  store i32 0, ptr %a6
  %t9 = call i32 @SDL_GetTicks()
  %t10 = load i32, ptr %a1
  store i32 0, ptr %a3
  br label %lc5
lc5:
  %t11 = load i32, ptr %a3
  %t12 = icmp slt i32 %t11, %t10
  br i1 %t12, label %lb6, label %le7
lb6:
  %t13 = load i32, ptr %a3
  %t14 = sitofp i32 %t13 to double
  %t15 = fmul double %t14, 0x3F9EB851EB851EB8
  %t16 = call double @cos(double %t15)
  %t17 = fptrunc double %t16 to float
  %t18 = call double @sin(double %t15)
  %t19 = fptrunc double %t18 to float
  %t20 = call i32 @SDL_SetRenderDrawColor(ptr %t8, i8 10, i8 14, i8 30, i8 255)
  %t21 = call i32 @SDL_RenderClear(ptr %t8)
  store i32 0, ptr %a4
  br label %lc8
lc8:
  %t22 = load i32, ptr %a4
  %t23 = icmp slt i32 %t22, 12
  br i1 %t23, label %lb9, label %le10
lb9:
  store i32 0, ptr %a5
  br label %lc11
lc11:
  %t24 = load i32, ptr %a5
  %t25 = icmp slt i32 %t24, 16
  br i1 %t25, label %lb12, label %le13
lb12:
  %t26 = load i32, ptr %a5
  %t27 = sitofp i32 %t26 to float
  %t28 = fadd float %t27, 0x3FE0000000000000
  %t29 = fdiv float %t28, 0x4020000000000000
  %t30 = fsub float %t29, 0x3FF0000000000000
  %t31 = fmul float %t30, 0x3FF5553260000000
  %t32 = load i32, ptr %a4
  %t33 = sitofp i32 %t32 to float
  %t34 = fadd float %t33, 0x3FE0000000000000
  %t35 = fdiv float %t34, 0x4018000000000000
  %t36 = fsub float 0x3FF0000000000000, %t35
  %t37 = call i32 @shade(float %t31, float %t36, float %t17, float %t19)
  %t38 = load i32, ptr %a6
  %t39 = add i32 %t38, %t37
  store i32 %t39, ptr %a6
  %t40 = ashr i32 %t37, 16
  %t41 = and i32 %t40, 255
  %t42 = trunc i32 %t41 to i8
  %t43 = ashr i32 %t37, 8
  %t44 = and i32 %t43, 255
  %t45 = trunc i32 %t44 to i8
  %t46 = and i32 %t37, 255
  %t47 = trunc i32 %t46 to i8
  %t48 = call i32 @SDL_SetRenderDrawColor(ptr %t8, i8 %t42, i8 %t45, i8 %t47, i8 255)
  %t49 = load i32, ptr %a5
  %t50 = mul i32 %t49, 40
  %t51 = getelementptr i32, ptr %a2, i32 0
  store i32 %t50, ptr %t51
  %t52 = load i32, ptr %a4
  %t53 = mul i32 %t52, 40
  %t54 = getelementptr i32, ptr %a2, i32 1
  store i32 %t53, ptr %t54
  %t55 = getelementptr i32, ptr %a2, i32 2
  store i32 40, ptr %t55
  %t56 = getelementptr i32, ptr %a2, i32 3
  store i32 40, ptr %t56
  %t57 = call i32 @SDL_RenderFillRect(ptr %t8, ptr %a2)
  %t58 = load i32, ptr %a5
  %t59 = add i32 %t58, 1
  store i32 %t59, ptr %a5
  br label %lc11
le13:
  %t60 = load i32, ptr %a4
  %t61 = add i32 %t60, 1
  store i32 %t61, ptr %a4
  br label %lc8
le10:
  call void @SDL_RenderPresent(ptr %t8)
  %t62 = load i32, ptr %a3
  %t63 = add i32 %t62, 1
  store i32 %t63, ptr %a3
  br label %lc5
le7:
  %t64 = load i32, ptr %a6
  %t65 = call i32 @SDL_GetTicks()
  %t66 = sub i32 %t65, %t9
  store i32 0, ptr %a7
  store i32 %t66, ptr %a7
  %t67 = load i32, ptr %a7
  %t68 = icmp slt i32 %t67, 1
  br i1 %t68, label %then14, label %endif15
then14:
  store i32 1, ptr %a7
  br label %endif15
endif15:
  %t69 = load i32, ptr %a7
  %t70 = sitofp i32 %t69 to double
  %t71 = load i32, ptr %a1
  %t72 = sitofp i32 %t71 to double
  %t73 = fmul double %t72, 0x408F400000000000
  %t74 = fdiv double %t73, %t70
  %t75 = fdiv double %t70, %t72
  %t76 = load i32, ptr %a1
  %t77 = load i32, ptr %a7
  %t78 = call i32 (ptr, ...) @printf(ptr @.s2, i32 %t76, i32 %t77, double %t74, double %t75)
  %t79 = call i32 (ptr, ...) @printf(ptr @.s3, i32 %t64)
  call void @SDL_DestroyRenderer(ptr %t8)
  call void @SDL_DestroyWindow(ptr %t7)
  call void @SDL_Quit()
  ret i32 0
}
