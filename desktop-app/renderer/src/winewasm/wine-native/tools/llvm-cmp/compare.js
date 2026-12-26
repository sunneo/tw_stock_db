'use strict';
// node compare.js <擷取檔> <wasm 資料夾> [literal]：同一份錄到的輸入，分別給我們的翻譯碼與 LLVM 編的 wasm 跑；輸出都要和錄到的逐位元組相同，再比動態指令數。
const fs = require('fs'), C = require('./case.js'), W = require('./wasm_ops.js'), X87 = require('../../../x87.js');
const [, , file, dir] = process.argv, h = C.load(file), BASE = 0x58000000;
// 正弦餘弦：和翻譯器同一份核心，結果捨入成雙精度
const trig = (cos) => { const S = new Int32Array(128), f = new Float64Array(1), u = new Uint32Array(f.buffer); return (x) => {
  f[0] = x; const ex = (u[1] >>> 20) & 0x7ff; if (x === 0) return cos ? 1 : x; if (ex === 0 || ex === 0x7ff) throw new Error('超出範圍');
  S[100] = 1; S[84] = u[0]; S[85] = u[1]; S[68] = -1; S[69] = (x < 0 ? 0x8000 : 0) | (ex - 1023 + 16383); if (!X87.trigMirror(S, 0, cos, 0)) throw new Error('沒算出來');
  const m = (BigInt(S[102] >>> 0) << 32n) | BigInt(S[101] >>> 0), se = S[69] & 0xffff; return (se & 0x8000 ? -1 : 1) * Number(m) * 2 ** ((se & 0x7fff) - 16383 - 63); }; };
let trigN = 0; const sin = trig(false), cos = trig(true);
// 每個函式：引數怎麼從錄到的進入狀態取、輸出在哪裡（[起, 長]）
const LIT = process.argv[4] === 'literal';   // matmul_literal.ll：唯一的引數是客體的 ebp
const DEF = {
  matmul: { args: (S, r32) => { const p = S[4] >>> 0; return LIT ? [p - 4] : [r32(p + 4), r32(p + 8), r32(p + 12)]; }, out: (a, r32) => [LIT ? r32(a[0] + 8) : a[0], 64] },
  ring: { args: (S, r32) => { const bp = S[5] >>> 0; return [r32(bp + 8), r32(bp - 0xc), 0x5b04a8]; }, out: (a, r32) => [a[1], (r32(a[0]) + 1) * 64] },
};
const add = (a, b) => { for (const k in b) a[k] = (a[k] || 0) + b[k]; return a; }, sum = {};
for (const c of h.cases) {
  if (!fs.existsSync(dir + '/' + c.name + '.wasm')) continue;
  const D = DEF[c.name], m = C.machine(h, c), cpu = m.cpu, u32 = new Uint32Array(cpu.buf), r32 = (a) => new DataView(cpu.buf).getUint32(a, true), segs = [], T = sum[c.name] = sum[c.name] || { n: 0, x86: 0, ok: 0, jit: null, ll: null, jitB: 0, llB: 0, other: new Set() };
  const I = { base: BASE, segs, stateBase: cpu.stateBase, protBase: cpu.protBase, cacheBase: cpu.cacheBase, top: h.meta.memBytes, tag: 0, purpose: true };
  // 甲：翻譯碼。跑到不再退回直譯、不再編新模組
  let bytes = 0; cpu.jitRec = { key: 'cmp', stats: {}, esc: false, instrument(b) { bytes += b.length; return W.instrument(b, I); } };
  let last, n = 0; do { last = cpu.stats.interp + segs.length; m.run(); n++; } while (n < 60 && (n < 8 || cpu.stats.interp + segs.length !== last));
  u32.fill(0, BASE >>> 2, (BASE >>> 2) + segs.length); const i0 = cpu.stats.interp; m.run(); const J = W.tally(segs, u32, BASE);
  const bad = m.diff().length + m.regs().length, interp = cpu.stats.interp - i0;
  // 乙：LLVM。同一塊記憶體，先還原成進入狀態
  m.reset(); const S = c.in.S, args = D.args(S, r32), [oa, on] = D.out(args, r32), raw = new Uint8Array(fs.readFileSync(dir + '/' + c.name + '.wasm')), L = [], env = { __linear_memory: cpu.memory, x87sin: (x) => { trigN++; return sin(x); }, x87cos: (x) => { trigN++; return cos(x); } };
  new WebAssembly.Instance(new WebAssembly.Module(raw), { env }).exports[c.name](...args);
  const got = Buffer.from(m.u8.slice(oa, oa + on)), left = m.diff(), badL = left.filter(([a]) => a >= oa && a < oa + on).length, esp = S[4] >>> 0;
  for (const [a] of left) if (!(a >= oa && a < oa + on) && !(a > esp - 65536 && a < esp + 0x200)) T.other.add(a & ~3);   // 堆疊以外、輸出以外，翻譯碼有寫而 LLVM 版沒寫的
  m.reset(); trigN = 0; u32.fill(0, BASE >>> 2, (BASE >>> 2) + 4096); new WebAssembly.Instance(new WebAssembly.Module(W.instrument(raw, Object.assign({}, I, { segs: L, purpose: false }))), { env }).exports[c.name](...args);
  const R = W.tally(L, u32, BASE); if (Buffer.compare(got, Buffer.from(m.u8.slice(oa, oa + on)))) throw new Error('計數版結果不同');
  const same = !bad && !interp && !badL; T.n++; T.x86 += c.out.steps; T.ok += same; T.jitB = bytes; T.llB = raw.length; T.trig = trigN;
  console.log(c.name + '#' + c.call, same ? '兩邊都逐位元組相同' : '不同：翻譯碼 ' + bad + '、直譯 ' + interp + '、LLVM ' + badL, '輸出 ' + on + ' 位元組，x86 ' + c.out.steps, '翻譯碼 ' + J.work, 'LLVM ' + R.work);
  T.jit = T.jit || { k: {}, mem: {}, use: {}, useM: {}, work: 0, total: 0 }; T.ll = T.ll || { k: {}, mem: {}, work: 0, total: 0 };
  for (const [a, b] of [[T.jit, J], [T.ll, R]]) { add(a.k, b.k); add(a.mem, b.mem); if (a.use) { add(a.use, b.use); add(a.useM, b.useM); } a.work += b.work; a.total += b.total; }
}
for (const [k, T] of Object.entries(sum)) {
  const p = (x) => (x / T.n).toFixed(0), mem = (o, re) => Object.entries(o.mem).filter(([a]) => re.test(a)).reduce((n, [, v]) => n + v, 0);
  console.log(`\n== ${k}：${T.ok}/${T.n} 組相同；平均每次呼叫`); console.log('                 翻譯碼      LLVM     倍數');
  const row = (n, a, b) => console.log(n.padEnd(12, '　') + p(a).padStart(9) + p(b).padStart(10) + (b ? (a / b).toFixed(1) + ' 倍' : '－').padStart(10));
  console.log('x86 指令 ' + p(T.x86) + '；wasm 位元組 ' + T.jitB + '（所有相關模組）對 ' + T.llB + '；正弦餘弦呼叫（LLVM 版）' + (T.trig || 0));
  row('實際工作指令', T.jit.work, T.ll.work); row('全部指令', T.jit.total, T.ll.total); row('遊戲記憶體讀', mem(T.jit, /^遊戲讀/), mem(T.ll, /^遊戲讀/)); row('遊戲記憶體寫', mem(T.jit, /^遊戲寫/), mem(T.ll, /^遊戲寫/)); row('自己的資料讀', mem(T.jit, /^(權|狀|返).*讀/), 0); row('自己的資料寫', mem(T.jit, /^(權|狀|返).*寫/), 0);
  for (const x of ['浮點運算', '浮點轉換', '浮點比較', '位元轉型', '整數運算', '整數比較', '分支', '選擇', '呼叫', '整段複製填值']) row(x, T.jit.k[x] || 0, T.ll.k[x] || 0);
  console.log('翻譯碼的用途：'); for (const [u, v] of Object.entries(T.jit.use).sort((a, b) => b[1] - a[1])) console.log('  ' + u.padEnd(9, '　') + p(v).padStart(8) + ((100 * v / T.jit.work).toFixed(1) + '%').padStart(8) + '  其中記憶體 ' + p(T.jit.useM[u] || 0));
  if (T.other.size) console.log('翻譯碼另外寫了（堆疊與輸出以外）：' + [...T.other].slice(0, 12).map((a) => '0x' + a.toString(16)).join(' ') + ' 共 ' + T.other.size + ' 格');
}
