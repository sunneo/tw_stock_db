# python -X utf8 build_ll.py <輸入.ll> <輸出.wasm> [最佳化等級=3]：用 llvmlite 內附的 LLVM（真的 LLVM，不是 uml/llvm_core.js）編成可直接載入的 wasm
# 目的檔本身就是合法模組，只差匯出表；這裡補上（沒有連結器，所以只支援單檔、沒有全域資料的函式）
import sys
import llvmlite.binding as L
L.initialize_all_targets(); L.initialize_all_asmprinters()
src, out = sys.argv[1:3]; lvl = int(sys.argv[3]) if len(sys.argv) > 3 else 3
m = L.parse_assembly(open(src, encoding='utf8').read()); m.verify()
tm = L.Target.from_triple('wasm32-unknown-unknown').create_target_machine(opt=lvl, reloc='static', codemodel='default')
pto = L.create_pipeline_tuning_options(speed_level=lvl); pb = L.create_pass_builder(tm, pto)
if lvl: pb.getModulePassManager().run(m, pb)
b = tm.emit_object(m)
def leb(b, p):
    r = s = 0
    while True:
        c = b[p]; p += 1; r |= (c & 127) << s; s += 7
        if not c & 128: return r, p
def ul(v):
    o = []
    while True:
        c = v & 127; v >>= 7; o.append(c | (128 if v else 0))
        if not v: return bytes(o)
secs = []; p = 8
while p < len(b):
    i = b[p]; n, p = leb(b, p + 1); secs.append((i, b[p:p + n])); p += n
nimp = 0
for i, s in secs:
    if i == 2:
        k, q = leb(s, 0)
        for _ in range(k):
            for _ in range(2): l, q = leb(s, q); q += l
            kd = s[q]; q += 1
            if kd == 0: nimp += 1; _, q = leb(s, q)
            elif kd == 3: q += 2
            else:
                if kd == 1: q += 1
                f = s[q]; _, q = leb(s, q + 1)
                if f & 1: _, q = leb(s, q)
names = [f.name for f in m.functions if not f.is_declaration]
exp = ul(len(names)) + b''.join(ul(len(n.encode())) + n.encode() + b'\0' + ul(nimp + k) for k, n in enumerate(names))
r = bytes(b[:8]); done = False
for i, s in secs:
    if i == 0: continue
    if i >= 8 and not done: r += b'\7' + ul(len(exp)) + exp; done = True
    r += bytes([i]) + ul(len(s)) + bytes(s)
open(out, 'wb').write(r); print(out, len(r), '位元組', names, 'LLVM', '.'.join(map(str, L.llvm_version_info)))
