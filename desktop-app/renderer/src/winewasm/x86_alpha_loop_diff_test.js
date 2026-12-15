// user32 _create_alpha_bitmap 內層 premultiply 迴圈（installAlphaLoop）的差分測試。
// 同一組隨機輸入：直譯原迴圈（A，無攔截）與攔截版（B，JS 原生）比對 eax..edi（全部）、旗標 ZF SF CF OF、像素記憶體。
// 需要 user32.dll：預設讀 ai-temp/wspi-assets-wine/wine/i386-windows/user32.dll（可用 USER32 環境變數指定）；找不到就報錯。
// 測試把 user32 的 RVA 0x5cae0..0x5cce0 原樣複製到測試記憶體，末尾補 ret（出口），不需要完整載入模組。
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const X = require('./x86_subset.js');

const DEF = path.join(__dirname, '..', '..', '..', '..', 'ai-temp', 'wspi-assets-wine', 'wine', 'i386-windows', 'user32.dll');
const FILE = process.env.USER32 || DEF;
if (!fs.existsSync(FILE)) { console.error('找不到 ' + FILE + '（設 USER32 指定）'); process.exit(2); }
const img = fs.readFileSync(FILE);
const L = X.ALPHA_LOOP;
const BASE = 0x01000000, MEM = 1 << 25;
const DATA = 0x200000, ESP0 = 0x280000, EBP0 = 0x2a0000;
const ITER = +(process.env.ACCEL_ITER || 800);
let seed = 20261216;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);

function mkCpu() {
  const cpu = new X.X86Cpu({ memBytes: MEM });
  const u8 = new Uint8Array(cpu.buf);
  // user32 的 0x5cae0..0x5cce0 原樣複製；0x5cce0 放 ret（出口）
  u8.set(img.subarray(L.entryRva, L.exitRva), BASE + L.entryRva);
  u8[BASE + L.exitRva] = 0xc3;
  return cpu;
}
const A = mkCpu(), B = mkCpu();
const accB = X.installAlphaLoop(B, BASE);
assert(accB, '指紋不符：user32 版本與 ALPHA_LOOP 不同');

function setCase(cpu, c) {
  const u8 = new Uint8Array(cpu.buf), dv = cpu.dv, S = cpu.S;
  u8.set(c.pix, DATA);
  dv.setInt32(EBP0 - 0x1c, c.w, true); dv.setInt32(EBP0 - 0x20, c.h, true);
  dv.setUint32(ESP0, X.HALT, true);
  S[0] = c.regs.eax; S[1] = c.ptr; S[2] = c.regs.edx; S[3] = c.regs.ebx; S[4] = ESP0; S[5] = EBP0; S[6] = c.regs.esi; S[7] = c.i0;
  S[8] = c.regs.zf; S[9] = c.regs.sf; S[10] = c.regs.cf; S[11] = c.regs.of;
}
function runCase(cpu, c) {
  setCase(cpu, c);
  let err = null;
  try { cpu.run(BASE + L.loopRva); } catch (e) { err = e; }
  const u8 = new Uint8Array(cpu.buf);
  return { err: err ? err.constructor.name + ':' + err.message : 'none', S: Array.from(cpu.S.slice(0, 12)), mem: u8.slice(DATA, DATA + c.pix.length) };
}
function genCase() {
  const w = 1 + ri(64), h = 1 + ri(64), total = w * h;
  const i0 = rnd() < 0.7 ? 0 : ri(total);   // 迴圈頭的 edi（第一次進入為 0；回邊時為中途）
  const pix = new Uint8Array(4 * total);
  for (let i = 0; i < pix.length; i++) {
    const r = rnd();
    pix[i] = r < 0.06 ? 0 : r < 0.12 ? 255 : ri(256);   // alpha=0／255 與任意值
  }
  let ptr = DATA;
  const k = rnd();
  if (k < 0.03) ptr = 0;                    // 空指標：直譯器與攔截版都應出錯（攔截版拒絕，交給直譯器）
  else if (k < 0.05) ptr = DATA + 4 * ri(4);   // 起點偏移
  const regs = { eax: ri(0x7fffffff), edx: ri(0x7fffffff), ebx: ri(0x7fffffff), esi: 0x80808081, zf: ri(2), sf: ri(2), cf: ri(2), of: ri(2) };
  return { w, h, i0, pix, ptr, regs };
}

let failures = 0, n = 0;
for (let it = 0; it < ITER; it++) {
  const c = genCase();
  const ra = runCase(A, c);
  const rb = runCase(B, c);
  n++;
  const ctx = 'it#' + it + ' w=' + c.w + ' h=' + c.h + ' i0=' + c.i0 + ' ptr=0x' + c.ptr.toString(16);
  if (ra.err !== rb.err) { failures++; if (failures <= 3) console.log('ERR MISMATCH', ctx, ra.err, '|', rb.err); continue; }
  for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    if (ra.S[k] !== rb.S[k]) { failures++; if (failures <= 3) console.log('REG MISMATCH', ctx, 'slot', k, ra.S[k], rb.S[k]); break; }
  }
  if (ra.err === 'none') {
    for (let i = 0; i < ra.mem.length; i++) if (ra.mem[i] !== rb.mem[i]) { failures++; if (failures <= 3) console.log('MEM MISMATCH', ctx, 'at', i, 'interp', ra.mem[i], 'accel', rb.mem[i], 'src', c.pix[i], 'alpha', c.pix[(i&~3)+3]); break; }
  }
}
const st = accB.stats;
console.log('alpha_loop hits', st.hits.alpha_loop, 'declines', st.declines.alpha_loop, '比對', n);
if (failures) { console.log('FAIL 不一致 ' + failures); process.exit(1); }
console.log('alpha loop diff ok (' + ITER + ' cases)');
