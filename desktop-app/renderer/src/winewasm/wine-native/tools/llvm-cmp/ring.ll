; 環形頂點（依行為重寫）：i＝0..n 各兩個頂點（下圈、上圈），每個頂點 8 個 32 位元欄位：x y z 0 顏色 0 u v。
; 參數區（位元組位移）：0 段數、40／44 兩圈半徑、48／52 兩圈顏色、56 上圈高度、104 u 起點、108 上圈 v、112 u 終點、116 下圈 v。
; 正弦餘弦由宿主提供，和翻譯器用同一份（結果捨入成雙精度）；宣告成沒有副作用，同一個角度可以共用。
target triple = "wasm32-unknown-unknown"
declare double @x87sin(double) #0
declare double @x87cos(double) #0
attributes #0 = { nounwind willreturn memory(none) }

define ptr @ring(ptr %c, ptr %out, ptr %twopi) {
entry:
  br label %loop
loop:
  %i = phi i32 [ 0, %entry ], [ %i1, %body ]
  %o = phi ptr [ %out, %entry ], [ %o1, %body ]
  %n = load i32, ptr %c, align 4
  %go = icmp sle i32 %i, %n
  br i1 %go, label %body, label %exit
body:
  %nd = sitofp i32 %n to double
  %id = sitofp i32 %i to double
  %tp = load double, ptr %twopi, align 8
  %st = fdiv double %tp, %nd
  %an = fmul double %st, %id
  %ang = fptrunc double %an to float
  %pu0 = getelementptr i8, ptr %c, i32 104
  %pu1 = getelementptr i8, ptr %c, i32 112
  %u0f = load float, ptr %pu0, align 4
  %u1f = load float, ptr %pu1, align 4
  %u0 = fpext float %u0f to double
  %u1 = fpext float %u1f to double
  %du = fsub double %u1, %u0
  %du1 = fdiv double %du, %nd
  %du2 = fmul double %du1, %id
  %ud = fadd double %du2, %u0
  %u = fptrunc double %ud to float
  %ad = fpext float %ang to double
  %sn = call double @x87sin(double %ad)
  %cs = call double @x87cos(double %ad)
  %pr0 = getelementptr i8, ptr %c, i32 40
  %r0f = load float, ptr %pr0, align 4
  %r0 = fpext float %r0f to double
  %x0d = fmul double %cs, %r0
  %x0 = fptrunc double %x0d to float
  %z0d = fmul double %sn, %r0
  %z0 = fptrunc double %z0d to float
  %pc0 = getelementptr i8, ptr %c, i32 48
  %c0 = load i32, ptr %pc0, align 4
  %pv0 = getelementptr i8, ptr %c, i32 116
  %v0 = load i32, ptr %pv0, align 4
  store float %x0, ptr %o, align 4
  %o4 = getelementptr i8, ptr %o, i32 4
  store i32 0, ptr %o4, align 4
  %o8 = getelementptr i8, ptr %o, i32 8
  store float %z0, ptr %o8, align 4
  %o12 = getelementptr i8, ptr %o, i32 12
  store i32 0, ptr %o12, align 4
  %o16 = getelementptr i8, ptr %o, i32 16
  store i32 %c0, ptr %o16, align 4
  %o20 = getelementptr i8, ptr %o, i32 20
  store i32 0, ptr %o20, align 4
  %o24 = getelementptr i8, ptr %o, i32 24
  store float %u, ptr %o24, align 4
  %o28 = getelementptr i8, ptr %o, i32 28
  store i32 %v0, ptr %o28, align 4
  %pr1 = getelementptr i8, ptr %c, i32 44
  %r1f = load float, ptr %pr1, align 4
  %r1 = fpext float %r1f to double
  %x1d = fmul double %cs, %r1
  %x1 = fptrunc double %x1d to float
  %z1d = fmul double %sn, %r1
  %z1 = fptrunc double %z1d to float
  %ph = getelementptr i8, ptr %c, i32 56
  %h = load i32, ptr %ph, align 4
  %pc1 = getelementptr i8, ptr %c, i32 52
  %c1 = load i32, ptr %pc1, align 4
  %pv1 = getelementptr i8, ptr %c, i32 108
  %v1 = load i32, ptr %pv1, align 4
  %o32 = getelementptr i8, ptr %o, i32 32
  store float %x1, ptr %o32, align 4
  %o36 = getelementptr i8, ptr %o, i32 36
  store i32 %h, ptr %o36, align 4
  %o40 = getelementptr i8, ptr %o, i32 40
  store float %z1, ptr %o40, align 4
  %o44 = getelementptr i8, ptr %o, i32 44
  store i32 0, ptr %o44, align 4
  %o48 = getelementptr i8, ptr %o, i32 48
  store i32 %c1, ptr %o48, align 4
  %o52 = getelementptr i8, ptr %o, i32 52
  store i32 0, ptr %o52, align 4
  %o56 = getelementptr i8, ptr %o, i32 56
  store float %u, ptr %o56, align 4
  %o60 = getelementptr i8, ptr %o, i32 60
  store i32 %v1, ptr %o60, align 4
  %o1 = getelementptr i8, ptr %o, i32 64
  %i1 = add i32 %i, 1
  br label %loop
exit:
  ret ptr %o
}
