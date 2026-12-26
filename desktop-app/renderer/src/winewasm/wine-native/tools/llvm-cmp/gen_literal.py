# 產生 matmul_literal.ll：照 x86 逐道寫的矩陣相乘。每次讀寫客體記憶體（含堆疊變數）都標 volatile，LLVM 不能省；暫存器、旗標、浮點堆疊則可以自由最佳化。
# 這是「不改遊戲自己的寫法」時翻譯器能到的下限；memset／memcpy 用 rep stos／movs 對應的整段指令
import sys
L=[]; n=0
def v():
    global n; n+=1; return '%v'+str(n)
def ld(base,off,ty='i32'):
    a=v(); r=v(); L.append(f'  {a} = getelementptr i8, ptr {base}, i32 {off}'); L.append(f'  {r} = load volatile {ty}, ptr {a}, align 4'); return r
def st(base,off,x,ty='i32'):
    a=v(); L.append(f'  {a} = getelementptr i8, ptr {base}, i32 {off}'); L.append(f'  store volatile {ty} {x}, ptr {a}, align 4')
def op(s): r=v(); L.append(f'  {r} = {s}'); return r
def lab(s): L.append(s+':')
def idx(i,s): return op(f'add i32 {op(f"shl i32 {s}, 2")}, {i}')
def fl(p,i): q=op(f'inttoptr i32 {p} to ptr'); return op(f'load volatile float, ptr {op(f"getelementptr float, ptr {q}, i32 {i}")}, align 4')
L.append('target triple = "wasm32-unknown-unknown"\ndeclare void @llvm.memset.p0.i32(ptr, i8, i32, i1)\ndeclare void @llvm.memcpy.p0.p0.i32(ptr, ptr, i32, i1)\n; bp＝客體的 ebp（參數在 +8、+12、+16）\ndefine void @matmul(ptr %bp) {')
st('%bp',-0x44,ld('%bp',0xc)); st('%bp',-0x4c,ld('%bp',0x10)); t=op('getelementptr i8, ptr %bp, i32 -64'); L.append(f'  call void @llvm.memset.p0.i32(ptr {t}, i8 0, i32 64, i1 true)')
st('%bp',-0x48,'0'); L.append('  br label %ic')
lab('ii'); st('%bp',-0x48,op(f'add i32 {ld("%bp",-0x48)}, 1')); L.append('  br label %ic')
lab('ic'); L.append(f'  br i1 {op(f"icmp sge i32 {ld(chr(37)+chr(98)+chr(112),-0x48)}, 4")}, label %done, label %j0')
lab('j0'); st('%bp',-0x50,'0'); L.append('  br label %jc')
lab('ji'); st('%bp',-0x50,op(f'add i32 {ld("%bp",-0x50)}, 1')); L.append('  br label %jc')
lab('jc'); L.append(f'  br i1 {op(f"icmp sge i32 {ld(chr(37)+chr(98)+chr(112),-0x50)}, 4")}, label %ii, label %k0')
lab('k0'); st('%bp',-0x54,'0'); L.append('  br label %kc')
lab('ki'); st('%bp',-0x54,op(f'add i32 {ld("%bp",-0x54)}, 1')); L.append('  br label %kc')
lab('kc'); L.append(f'  br i1 {op(f"icmp sge i32 {ld(chr(37)+chr(98)+chr(112),-0x54)}, 4")}, label %ji, label %kb')
lab('kb')
a=ld('%bp',-0x48); c=ld('%bp',-0x50); d=idx(c,a); a=ld('%bp',-0x54); c=ld('%bp',-0x50); e=idx(c,a); x=fl(ld('%bp',-0x44),e); a=ld('%bp',-0x48); c=ld('%bp',-0x54); e=idx(c,a); y=fl(ld('%bp',-0x4c),e)
m=op(f'fmul double {op(f"fpext float {x} to double")}, {op(f"fpext float {y} to double")}')
ta=op(f'getelementptr float, ptr {t}, i32 {d}'); z=op(f'load volatile float, ptr {ta}, align 4'); m=op(f'fadd double {m}, {op(f"fpext float {z} to double")}')
d=ld('%bp',-0x48); a=ld('%bp',-0x50); e=idx(a,d); ta=op(f'getelementptr float, ptr {t}, i32 {e}'); L.append(f'  store volatile float {op(f"fptrunc double {m} to float")}, ptr {ta}, align 4\n  br label %ki')
lab('done'); o=op(f'inttoptr i32 {ld(chr(37)+chr(98)+chr(112),8)} to ptr'); L.append(f'  call void @llvm.memcpy.p0.p0.i32(ptr align 1 {o}, ptr {t}, i32 64, i1 true)\n  ret void\n}}')
open(sys.argv[1],'w',encoding='utf8',newline='\n').write('\n'.join(L)+'\n')
