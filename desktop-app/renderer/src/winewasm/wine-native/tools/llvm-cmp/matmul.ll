; 4×4 單精度矩陣相乘（依行為重寫）。乘積與加總用雙精度，每一步存回單精度——和 x87 在 53 位元精度下的結果逐位元相同。
; out 可以和 a、b 重疊，所以先算進暫存，最後才寫出去。
target triple = "wasm32-unknown-unknown"

define void @matmul(ptr %out, ptr %a, ptr %b) {
entry:
  %t = alloca [16 x float], align 16
  call void @llvm.memset.p0.i32(ptr %t, i8 0, i32 64, i1 false)
  br label %li
li:
  %i = phi i32 [ 0, %entry ], [ %i1, %li.end ]
  br label %lj
lj:
  %j = phi i32 [ 0, %li ], [ %j1, %lj.end ]
  %i4 = shl i32 %i, 2
  %ij = add i32 %i4, %j
  %pt = getelementptr float, ptr %t, i32 %ij
  br label %lk
lk:
  %k = phi i32 [ 0, %lj ], [ %k1, %lk ]
  %k4 = shl i32 %k, 2
  %kj = add i32 %k4, %j
  %pa = getelementptr float, ptr %a, i32 %kj
  %ik = add i32 %i4, %k
  %pb = getelementptr float, ptr %b, i32 %ik
  %va = load float, ptr %pa, align 4
  %vb = load float, ptr %pb, align 4
  %da = fpext float %va to double
  %db = fpext float %vb to double
  %m = fmul double %da, %db
  %s0 = load float, ptr %pt, align 4
  %sd = fpext float %s0 to double
  %s1 = fadd double %m, %sd
  %s2 = fptrunc double %s1 to float
  store float %s2, ptr %pt, align 4
  %k1 = add i32 %k, 1
  %kc = icmp slt i32 %k1, 4
  br i1 %kc, label %lk, label %lj.end
lj.end:
  %j1 = add i32 %j, 1
  %jc = icmp slt i32 %j1, 4
  br i1 %jc, label %lj, label %li.end
li.end:
  %i1 = add i32 %i, 1
  %ic = icmp slt i32 %i1, 4
  br i1 %ic, label %li, label %done
done:
  call void @llvm.memcpy.p0.p0.i32(ptr align 1 %out, ptr %t, i32 64, i1 false)
  ret void
}
declare void @llvm.memset.p0.i32(ptr, i8, i32, i1)
declare void @llvm.memcpy.p0.p0.i32(ptr, ptr, i32, i1)
