// node renderer/src/uml/llvm_mem2reg.test.js -- 區域變數提升：輸出與不提升相同；位址外流的 alloca 不提升。
const L = require('./llvm_core.js');
const IR = `define void @bump(ptr %p) {
  %v = load i32, ptr %p
  %w = add i32 %v, 5
  store i32 %w, ptr %p
  ret void
}
define i32 @main() {
  %c = alloca i8
  %s = alloca i16
  %esc = alloca i32
  %arr = alloca [2 x i32]
  %i = alloca i32
  store i32 1000, ptr %esc
  call void @bump(ptr %esc)
  store i32 0, ptr %i
  br label %loop
loop:
  %k = load i32, ptr %i
  %n = add i32 %k, 1
  store i32 %n, ptr %i
  %more = icmp slt i32 %n, 300
  br i1 %more, label %loop, label %done
done:
  %t = trunc i32 %n to i8
  store i8 %t, ptr %c
  %cv = load i8, ptr %c
  %cz = zext i8 %cv to i32
  %wide = add i32 %n, 100000
  %t2 = trunc i32 %wide to i16
  store i16 %t2, ptr %s
  %sv = load i16, ptr %s
  %sz = zext i16 %sv to i32
  %e = load i32, ptr %esc
  %a = add i32 %cz, %sz
  %b = add i32 %a, %e
  ret i32 %b
}
`;
(async () => {
  const run = async (mem2reg) => { const r = L.compileIr(IR, { mem2reg }); if (!r.wasm) throw new Error(JSON.stringify(r.errors)); const { instance } = await WebAssembly.instantiate(r.wasm, {}); return { v: instance.exports.main(), bytes: r.wasm.length }; };
  const on = await run(true), off = await run(false), dflt = await run(undefined);
  const want = (300 & 255) + ((300 + 100000) & 65535) + 1005;
  const bad = [];
  if (on.v !== want) bad.push('提升後 ' + on.v + '，應為 ' + want);
  if (off.v !== want) bad.push('不提升 ' + off.v + '，應為 ' + want);
  if (!(on.bytes !== off.bytes && dflt.bytes === on.bytes)) bad.push('開關沒有生效 ' + [on.bytes, off.bytes, dflt.bytes]);
  console.log(bad.length ? 'FAILED: ' + bad.join('; ') : 'llvm_mem2reg: OK'); process.exit(bad.length ? 1 : 0);
})();
