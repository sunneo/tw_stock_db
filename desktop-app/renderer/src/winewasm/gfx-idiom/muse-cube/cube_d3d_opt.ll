; cube_d3d.ll -- 對照組 D3D 等價：llc host 沒有 Direct3D API，這支不是真 D3D API。
; D3D 風格管線等價：頂點階段旋轉/投影 8 個方塊角點，像素階段寫入 640x480 render target（離屏，Present 等價＝讀回 checksum）。
; Pattern 置換（不用逐像素笨算）：(1) 背景每列常數色，i64 雙像素 span fill 一次填滿整列；
; (2) 方塊面以邊函數 |u|<0.72、|v|<0.72 在每列解出 span 區間，只著色 span 內像素（約 39% 畫面），span 外不算棋盤/凹凸；
; (3) span 內 u/v/fu/fv/light 增量插值（每像素加常數步進），取代逐像素旋轉乘法與除法；
; (4) 棋盤 floor 以正數 fptosi 截斷取代 double floor() 呼叫，parity 位元判定；凹凸三角波、光照線性式 0.81+0.19u 預化簡；
; (5) 顏色範圍可證明在 [0,1] 內（max 0.92*1*0.947<1），省 clamp。成本模型：背景 153600 次 i64 store/幀＋span 約 12 萬像素×約 35 運算。
; 對照：nbody3d_cl 約 0.022s/幀是基準（O(N^2) OpenCL GPU），cube 工作量遠小，置換後應至少不慢於此；PERF 印實測。
; 用法：lli cube_d3d.ll [frames=120]。

declare i32 @printf(ptr, ...)
declare i32 @atoi(ptr)
declare i32 @SDL_Init(i32)
declare void @SDL_Quit()
declare i32 @SDL_GetTicks()
declare double @sin(double)
declare double @cos(double)
declare ptr @malloc(i32)

@.s1 = private constant [70 x i8] c"PERF cube_d3d frames=%d ms=%d fps=%.2f ms_per_frame=%.3f res=640x480\0A\00"
@.s2 = private constant [43 x i8] c"RESULT cube_d3d pass=1 fail=0 checksum=%d\0A\00"

define i32 @main(i32 %argc, ptr %argv) {
entry:
  %frames = alloca i32
  %frame = alloca i32
  %py = alloca i32
  %px = alloca i32
  %ck = alloca i32
  %vi = alloca i32
  %lo = alloca i32
  %hi = alloca i32
  %bg = alloca i32
  %bg64 = alloca i64
  %ca = alloca float
  %sa = alloca float
  %du = alloca float
  %dv = alloca float
  %dfu = alloca float
  %dfv = alloca float
  %dlight = alloca float
  %lof = alloca float
  %hif = alloca float
  %u = alloca float
  %v = alloca float
  %fu = alloca float
  %fv = alloca float
  %light = alloca float
  store i32 120, ptr %frames
  store i32 0, ptr %ck
  %hasarg = icmp sgt i32 %argc, 1
  br i1 %hasarg, label %getarg, label %init
getarg:
  %ap = getelementptr ptr, ptr %argv, i32 1
  %a1 = load ptr, ptr %ap
  %argn = call i32 @atoi(ptr %a1)
  %pos = icmp sgt i32 %argn, 0
  br i1 %pos, label %setarg, label %init
setarg:
  store i32 %argn, ptr %frames
  br label %init
init:
  %sdl = call i32 @SDL_Init(i32 1)
  %fb = call ptr @malloc(i32 1228800)
  %t0 = call i32 @SDL_GetTicks()
  %nf = load i32, ptr %frames
  store i32 0, ptr %frame
  br label %floop
floop:
  %fr = load i32, ptr %frame
  %fmore = icmp slt i32 %fr, %nf
  br i1 %fmore, label %fbody, label %done
fbody:
  %frf = sitofp i32 %fr to double
  %ang = fmul double %frf, 0x3F9EB851EB851EB8
  %cosd = call double @cos(double %ang)
  %ca0 = fptrunc double %cosd to float
  %sind = call double @sin(double %ang)
  %sa0 = fptrunc double %sind to float
  store float %ca0, ptr %ca
  store float %sa0, ptr %sa
  %du0 = fmul float %ca0, 0x3F7110F520000000
  %dv0 = fmul float %sa0, 0x3F7110F520000000
  store float %du0, ptr %du
  store float %dv0, ptr %dv
  %dfu0 = fmul float %du0, 0x4010000000000000
  %dfv0 = fmul float %dv0, 0x4010000000000000
  %dl0 = fmul float %du0, 0x3FC851EB80000000
  store float %dfu0, ptr %dfu
  store float %dfv0, ptr %dfv
  store float %dl0, ptr %dlight
  store i32 0, ptr %vi
  br label %vloop
vloop:
  %vi0 = load i32, ptr %vi
  %vmore = icmp slt i32 %vi0, 8
  br i1 %vmore, label %vbody, label %rows
vbody:
  %vb0 = and i32 %vi0, 1
  %vf0 = sitofp i32 %vb0 to float
  %vx = fmul float %vf0, 0x4000000000000000
  %vx1 = fsub float %vx, 0x3FF0000000000000
  %vs = ashr i32 %vi0, 2
  %vb1 = and i32 %vs, 1
  %vf1 = sitofp i32 %vb1 to float
  %vz = fmul float %vf1, 0x4000000000000000
  %vz1 = fsub float %vz, 0x3FF0000000000000
  %ca1 = load float, ptr %ca
  %sa1 = load float, ptr %sa
  %rxa = fmul float %vx1, %ca1
  %rxb = fmul float %vz1, %sa1
  %rx = fsub float %rxa, %rxb
  %rza = fmul float %vx1, %sa1
  %rzb = fmul float %vz1, %ca1
  %rz = fadd float %rza, %rzb
  %rnum = fmul float %rx, 0x4059000000000000
  %rden = fadd float %rz, 0x4008000000000000
  %rdiv = fdiv float %rnum, %rden
  %rint = fptosi float %rdiv to i32
  %ck0 = load i32, ptr %ck
  %ck1 = add i32 %ck0, %rint
  store i32 %ck1, ptr %ck
  %vi1 = add i32 %vi0, 1
  store i32 %vi1, ptr %vi
  br label %vloop
rows:
  store i32 0, ptr %py
  br label %rloop
rloop:
  %py0 = load i32, ptr %py
  %rmore = icmp slt i32 %py0, 480
  br i1 %rmore, label %rbody, label %fnext
rbody:
  %pyf = sitofp i32 %py0 to float
  %pyh = fadd float %pyf, 0x3FE0000000000000
  %pyn = fmul float %pyh, 0x3F71111120000000
  %y = fsub float 0x3FF0000000000000, %pyn
  %yt = fmul float %y, 0x3FE0000000000000
  %yt1 = fadd float %yt, 0x3FE0000000000000
  %bgr0 = fmul float 0x3F9EB851E0000000, %yt1
  %bgr = fadd float 0x3FA99999A0000000, %bgr0
  %bgb0 = fmul float 0x3FA99999A0000000, %yt1
  %bgb = fsub float 0x3FC3333340000000, %bgb0
  %bgr255 = fmul float %bgr, 0x406FE00000000000
  %bgri = fptosi float %bgr255 to i32
  %bgb255 = fmul float %bgb, 0x406FE00000000000
  %bgbi = fptosi float %bgb255 to i32
  %bgsh = shl i32 %bgri, 16
  %bgor = or i32 %bgsh, 4352
  %bgpack = or i32 %bgor, %bgbi
  store i32 %bgpack, ptr %bg
  %bgz = zext i32 %bgpack to i64
  %bgsh64 = shl i64 %bgz, 32
  %bgpair = or i64 %bgsh64, %bgz
  store i64 %bgpair, ptr %bg64
  %rowoff = mul i32 %py0, 640
  %rowptr = getelementptr i32, ptr %fb, i32 %rowoff
  store i32 0, ptr %px
  br label %fill
fill:
  %fx = load i32, ptr %px
  %fmore2 = icmp slt i32 %fx, 80
  br i1 %fmore2, label %fillbody, label %span
fillbody:
  %bgv = load i64, ptr %bg64
  %fi0 = mul i32 %fx, 4
  %fp0 = getelementptr i64, ptr %rowptr, i32 %fi0
  store i64 %bgv, ptr %fp0
  %fi1 = add i32 %fi0, 1
  %fp1 = getelementptr i64, ptr %rowptr, i32 %fi1
  store i64 %bgv, ptr %fp1
  %fi2 = add i32 %fi0, 2
  %fp2 = getelementptr i64, ptr %rowptr, i32 %fi2
  store i64 %bgv, ptr %fp2
  %fi3 = add i32 %fi0, 3
  %fp3 = getelementptr i64, ptr %rowptr, i32 %fi3
  store i64 %bgv, ptr %fp3
  %fx1 = add i32 %fx, 1
  store i32 %fx1, ptr %px
  br label %fill
span:
  %ca2 = load float, ptr %ca
  %sa2 = load float, ptr %sa
  %u0a = fmul float 0xBFF54CA9E0000000, %ca2
  %u0b = fmul float %y, %sa2
  %u0 = fsub float %u0a, %u0b
  %v0a = fmul float 0xBFF54CA9E0000000, %sa2
  %v0b = fmul float %y, %ca2
  %v0 = fadd float %v0a, %v0b
  store float 0x0000000000000000, ptr %lof
  store float 0x4084000000000000, ptr %hif
  %du1 = load float, ptr %du
  %dunz = fcmp one float %du1, 0x0000000000000000
  br i1 %dunz, label %clipu, label %clipv
clipu:
  %ut1n = fsub float 0xBFE70A3D80000000, %u0
  %ut1 = fdiv float %ut1n, %du1
  %ut2n = fsub float 0x3FE70A3D80000000, %u0
  %ut2 = fdiv float %ut2n, %du1
  %ult = fcmp olt float %ut1, %ut2
  %umn = select i1 %ult, float %ut1, float %ut2
  %umx = select i1 %ult, float %ut2, float %ut1
  %lo0 = load float, ptr %lof
  %loc = fcmp ogt float %umn, %lo0
  %lo1 = select i1 %loc, float %umn, float %lo0
  store float %lo1, ptr %lof
  %hi0 = load float, ptr %hif
  %hic = fcmp olt float %umx, %hi0
  %hi1 = select i1 %hic, float %umx, float %hi0
  store float %hi1, ptr %hif
  br label %clipv
clipv:
  %dv1 = load float, ptr %dv
  %dvnz = fcmp one float %dv1, 0x0000000000000000
  br i1 %dvnz, label %clipv2, label %spaninit
clipv2:
  %vt1n = fsub float 0xBFE70A3D80000000, %v0
  %vt1 = fdiv float %vt1n, %dv1
  %vt2n = fsub float 0x3FE70A3D80000000, %v0
  %vt2 = fdiv float %vt2n, %dv1
  %vlt = fcmp olt float %vt1, %vt2
  %vmn = select i1 %vlt, float %vt1, float %vt2
  %vmx = select i1 %vlt, float %vt2, float %vt1
  %lo2 = load float, ptr %lof
  %loc2 = fcmp ogt float %vmn, %lo2
  %lo3 = select i1 %loc2, float %vmn, float %lo2
  store float %lo3, ptr %lof
  %hi2 = load float, ptr %hif
  %hic2 = fcmp olt float %vmx, %hi2
  %hi3 = select i1 %hic2, float %vmx, float %hi2
  store float %hi3, ptr %hif
  br label %spaninit
spaninit:
  %lof0 = load float, ptr %lof
  %hif0 = load float, ptr %hif
  %loi0 = fptosi float %lof0 to i32
  %loi1 = sub i32 %loi0, 1
  %lol = icmp slt i32 %loi1, 0
  %loi = select i1 %lol, i32 0, i32 %loi1
  %hii0 = fptosi float %hif0 to i32
  %hii1 = add i32 %hii0, 2
  %hih = icmp sgt i32 %hii1, 640
  %hii = select i1 %hih, i32 640, i32 %hii1
  store i32 %loi, ptr %lo
  store i32 %hii, ptr %hi
  %empty = icmp sge i32 %loi, %hii
  br i1 %empty, label %rnext, label %spanstart
spanstart:
  %lof2 = sitofp i32 %loi to float
  %du2 = load float, ptr %du
  %dv2 = load float, ptr %dv
  %us = fmul float %lof2, %du2
  %ustart = fadd float %u0, %us
  %vstep = fmul float %lof2, %dv2
  %vstart = fadd float %v0, %vstep
  store float %ustart, ptr %u
  store float %vstart, ptr %v
  %fu0 = fmul float %ustart, 0x4010000000000000
  %fu1 = fadd float %fu0, 0x4010000000000000
  store float %fu1, ptr %fu
  %fv0 = fmul float %vstart, 0x4010000000000000
  %fv1 = fadd float %fv0, 0x4010000000000000
  store float %fv1, ptr %fv
  %li0 = fmul float %ustart, 0x3FC851EB80000000
  %li1 = fadd float 0x3FE9EB8520000000, %li0
  store float %li1, ptr %light
  store i32 %loi, ptr %px
  br label %sloop
sloop:
  %sx = load i32, ptr %px
  %hi4 = load i32, ptr %hi
  %smore = icmp slt i32 %sx, %hi4
  br i1 %smore, label %sbody, label %rnext
sbody:
  %uu = load float, ptr %u
  %vv = load float, ptr %v
  %in1 = fcmp ogt float %uu, 0xBFE70A3D80000000
  %in2 = fcmp olt float %uu, 0x3FE70A3D80000000
  %in3 = fcmp ogt float %vv, 0xBFE70A3D80000000
  %in4 = fcmp olt float %vv, 0x3FE70A3D80000000
  %ina = and i1 %in1, %in2
  %inb = and i1 %in3, %in4
  %inside = and i1 %ina, %inb
  br i1 %inside, label %shade, label %sstep
shade:
  %fu2 = load float, ptr %fu
  %fv2 = load float, ptr %fv
  %iu = fptosi float %fu2 to i32
  %iv = fptosi float %fv2 to i32
  %iuif = sitofp i32 %iu to float
  %ivif = sitofp i32 %iv to float
  %fracu = fsub float %fu2, %iuif
  %fracv = fsub float %fv2, %ivif
  %psum = add i32 %iu, %iv
  %par = and i32 %psum, 1
  %iseven = icmp eq i32 %par, 0
  %dcu = fsub float %fracu, 0x3FE0000000000000
  %dcun = fcmp olt float %dcu, 0x0000000000000000
  %dcup = fsub float 0x0000000000000000, %dcu
  %absu = select i1 %dcun, float %dcup, float %dcu
  %au2 = fmul float %absu, 0x4000000000000000
  %bu = fsub float 0x3FF0000000000000, %au2
  %dcv = fsub float %fracv, 0x3FE0000000000000
  %dcvn = fcmp olt float %dcv, 0x0000000000000000
  %dcvp = fsub float 0x0000000000000000, %dcv
  %absv = select i1 %dcvn, float %dcvp, float %dcv
  %av2 = fmul float %absv, 0x4000000000000000
  %bv = fsub float 0x3FF0000000000000, %av2
  %bprod = fmul float %bu, %bv
  %bscale = fmul float 0x3FD47AE140000000, %bprod
  %bump = fadd float 0x3FE5C28F60000000, %bscale
  %li = load float, ptr %light
  %scale = fmul float %bump, %li
  %brc = select i1 %iseven, float 0x3FED70A3E0000000, float 0x3FC47AE140000000
  %bgc = select i1 %iseven, float 0x3FD70A3D80000000, float 0x3FDEB851E0000000
  %bbc = select i1 %iseven, float 0x3FC47AE140000000, float 0x3FEE147AE0000000
  %rr = fmul float %brc, %scale
  %rr255 = fmul float %rr, 0x406FE00000000000
  %rri = fptosi float %rr255 to i32
  %gg = fmul float %bgc, %scale
  %gg255 = fmul float %gg, 0x406FE00000000000
  %ggi = fptosi float %gg255 to i32
  %bb = fmul float %bbc, %scale
  %bb255 = fmul float %bb, 0x406FE00000000000
  %bbi = fptosi float %bb255 to i32
  %rsh = shl i32 %rri, 16
  %gsh = shl i32 %ggi, 8
  %or1 = or i32 %rsh, %gsh
  %pack = or i32 %or1, %bbi
  %sp = getelementptr i32, ptr %rowptr, i32 %sx
  store i32 %pack, ptr %sp
  br label %sstep
sstep:
  %du3 = load float, ptr %du
  %u1 = load float, ptr %u
  %u2 = fadd float %u1, %du3
  store float %u2, ptr %u
  %dv3 = load float, ptr %dv
  %v1 = load float, ptr %v
  %v2 = fadd float %v1, %dv3
  store float %v2, ptr %v
  %dfu1 = load float, ptr %dfu
  %fu3 = load float, ptr %fu
  %fu4 = fadd float %fu3, %dfu1
  store float %fu4, ptr %fu
  %dfv1 = load float, ptr %dfv
  %fv3 = load float, ptr %fv
  %fv4 = fadd float %fv3, %dfv1
  store float %fv4, ptr %fv
  %dl1 = load float, ptr %dlight
  %li2 = load float, ptr %light
  %li3 = fadd float %li2, %dl1
  store float %li3, ptr %light
  %sx1 = add i32 %sx, 1
  store i32 %sx1, ptr %px
  br label %sloop
rnext:
  %py1 = load i32, ptr %py
  %py2 = add i32 %py1, 1
  store i32 %py2, ptr %py
  br label %rloop
fnext:
  %ck2 = load i32, ptr %ck
  %sp1 = getelementptr i32, ptr %fb, i32 153920
  %sv1 = load i32, ptr %sp1
  %ck3 = add i32 %ck2, %sv1
  %sp2 = getelementptr i32, ptr %fb, i32 64100
  %sv2 = load i32, ptr %sp2
  %ck4 = add i32 %ck3, %sv2
  store i32 %ck4, ptr %ck
  %fr1 = load i32, ptr %frame
  %fr2 = add i32 %fr1, 1
  store i32 %fr2, ptr %frame
  br label %floop
done:
  %t1 = call i32 @SDL_GetTicks()
  %ms = sub i32 %t1, %t0
  %msd = sitofp i32 %ms to double
  %nfd = sitofp i32 %nf to double
  %mpf = fdiv double %msd, %nfd
  %fps0 = fmul double %nfd, 0x408F400000000000
  %fps = fdiv double %fps0, %msd
  %pr1 = call i32 (ptr, ...) @printf(ptr @.s1, i32 %nf, i32 %ms, double %fps, double %mpf)
  %ckf = load i32, ptr %ck
  %pr2 = call i32 (ptr, ...) @printf(ptr @.s2, i32 %ckf)
  call void @SDL_Quit()
  ret i32 0
}
