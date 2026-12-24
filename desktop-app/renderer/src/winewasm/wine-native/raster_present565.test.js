// draw.present565：宿主向量核心要和轉接層客體迴圈逐位元相同；開關與退回要照規矩。node raster_present565.test.js
'use strict';
const assert = require('assert');
const RH = require('./raster_host.js');
const { createRegistry } = require('../opt_registry.js');

const expand = (v) => (((v & 0xF800) << 8) | ((v & 0xE000) << 3) | ((v & 0x07E0) << 5) | ((v & 0x0600) >> 1) | ((v & 0x001F) << 3) | ((v & 0x001C) >> 2)) >>> 0;
const memory = new WebAssembly.Memory({ initial: 512 });
function makeCpu(spec, shared) {
  const mem = shared ? new WebAssembly.Memory({ initial: 512, maximum: 512, shared: true }) : memory;
  const cpu = { memory: mem, dv: new DataView(mem.buffer), S: new Int32Array(64), opt: createRegistry(spec), cacheBase: mem.buffer.byteLength, pageProt: false, inner: 0 };
  cpu.onInt = () => { cpu.inner++; };
  RH.attach(cpu);
  return cpu;
}
const PARAM = 0x2000, SRC = 0x10000, DST = 0x200000;
function run(cpu, w, h, pitch, src = SRC, dst = DST) {
  [src, pitch, dst, w, h].forEach((v, i) => cpu.dv.setUint32(PARAM + i * 4, v >>> 0, true));
  cpu.S[0] = RH.CONV_MAGIC; cpu.S[3] = PARAM;
  cpu.onInt(0xfa, cpu);
  return cpu.S[0];
}

const on = makeCpu();
assert.strictEqual(on.dv.getUint32(RH.CONV_FLAG_ADDR, true), RH.CONV_MAGIC, '旗標');
// 全部 65536 種像素值
for (let v = 0; v < 65536; v++) on.dv.setUint16(SRC + v * 2, v, true);
assert.strictEqual(run(on, 256, 256, 512), 1);
for (let v = 0; v < 65536; v++) assert.strictEqual(on.dv.getUint32(DST + v * 4, true), expand(v), 'v=' + v);
// 寬度不是 8 的倍數、來源列有填充、目的緊排；目的後面不得多寫
let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647);
for (const [w, h] of [[1, 1], [7, 3], [8, 2], [9, 5], [15, 4], [641, 3], [640, 480]]) {
  const pitch = (w * 2 + 6) & ~1;
  for (let i = 0; i < h * pitch; i += 2) on.dv.setUint16(SRC + i, rnd() & 0xffff, true);
  on.dv.setUint32(DST + w * h * 4, 0xDEADBEEF, true);
  assert.strictEqual(run(on, w, h, pitch), 1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) assert.strictEqual(on.dv.getUint32(DST + (y * w + x) * 4, true), expand(on.dv.getUint16(SRC + y * pitch + x * 2, true)), w + 'x' + h);
  assert.strictEqual(on.dv.getUint32(DST + w * h * 4, true), 0xDEADBEEF);
}
let rep = on.opt.report().find((r) => r.id === 'draw.present565');
assert.ok(rep.hits === 8 && rep.on);
// 超界退回：不得寫任何東西
on.dv.setUint32(DST, 0x12345678, true);
assert.strictEqual(run(on, 640, 480, 1280, SRC, on.cacheBase - 100), 0);
assert.strictEqual(run(on, 0, 480, 1280), 0);
rep = on.opt.report().find((r) => r.id === 'draw.present565');
assert.deepStrictEqual(rep.fallbacks, { bounds: 1, size: 1 });
assert.strictEqual(on.dv.getUint32(DST, true), 0x12345678);
// 關閉：回 0，目的不動
const off = makeCpu('-draw.present565');
off.dv.setUint32(DST, 0x12345678, true);
assert.strictEqual(run(off, 16, 2, 32), 0);
assert.strictEqual(off.dv.getUint32(DST, true), 0x12345678);
// 帶執行權限的可寫頁（Wine 的資料堆）要做；唯讀頁與已知自我修改頁退回
on.pageProt = true; on.prot = new Uint8Array(1 << 12).fill(7);
assert.strictEqual(run(on, 16, 2, 32), 1);
on.prot[DST >>> 12] = 5; assert.strictEqual(run(on, 16, 2, 32), 0);
on.prot[DST >>> 12] = 7; on.smcPages = new Set([DST >>> 12]); assert.strictEqual(run(on, 16, 2, 32), 0);
on.smcPages = null; on.pageProt = false;
// 別的 int 不攔
on.S[0] = 1; on.onInt(0xfa, on); assert.strictEqual(on.inner, 1);
// 共享記憶體的客體（產品端協作執行緒）：核心匯入不起來時不得寫旗標
const sh = makeCpu(undefined, true);
console.log('共享記憶體：' + (sh.dv.getUint32(RH.CONV_FLAG_ADDR, true) === RH.CONV_MAGIC ? '可用' : '核心未載入'));
console.log('ok');
