// 本機硬體跑不到的指令對「規格／獨立算法」驗證：3DNow!、SHA、GFNI、MOVBE、ADX、SSE4a、
// 十進位調整（64 位元模式不能執行）、rsqrt／rcp（硬體是近似值，只比誤差）。
'use strict';
const assert = require('assert'), crypto = require('crypto');
const X = require('./x86_subset.js');
const PROG = 0x1000, D = 0x2000, ESP0 = 0x40000;
const cpu = new X.X86Cpu({ memBytes: 1 << 20 });
const bytes = (slot, n = 16) => new Uint8Array(cpu.buf, cpu.stateBase + 4 * slot, n);
const xmm = (r) => bytes(32 + 4 * r), mm = (r) => bytes(128 + 4 * r, 8);
const u32 = (b) => new Uint32Array(b.buffer, b.byteOffset, b.length / 4);
const f32 = (b) => new Float32Array(b.buffer, b.byteOffset, b.length / 4);
let n = 0;
function run(code) {
  cpu.flushCache(); cpu.dcache.clear();
  new Uint8Array(cpu.buf, PROG, 32).fill(0xc3); new Uint8Array(cpu.buf, PROG, code.length).set(code);
  cpu.S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  cpu.run(PROG); n++;
}
const eq = (a, b, msg) => assert.deepStrictEqual(a, b, msg);

// ── 3DNow!（mm2 ← mm2 op mm1）──
const now = (sfx, d, s, type = f32) => { type(mm(2)).set(d); type(mm(1)).set(s); run([0x0f, 0x0f, 0xd1, sfx]); return Array.from(f32(mm(2))); };
const nowU = (sfx, d, s) => { u32(mm(2)).set(d); u32(mm(1)).set(s); run([0x0f, 0x0f, 0xd1, sfx]); return Array.from(u32(mm(2))); };
eq(now(0x9e, [1.5, -2], [2, 0.25]), [3.5, -1.75], 'pfadd');
eq(now(0x9a, [5, 1], [2, 3]), [3, -2], 'pfsub');
eq(now(0xaa, [5, 1], [2, 3]), [-3, 2], 'pfsubr');
eq(now(0xb4, [3, -4], [2, 0.5]), [6, -2], 'pfmul');
eq(now(0x94, [1, 9], [2, 3]), [1, 3], 'pfmin');
eq(now(0xa4, [1, 9], [2, 3]), [2, 9], 'pfmax');
eq(now(0xae, [1, 2], [10, 20]), [3, 30], 'pfacc');
eq(now(0x8a, [5, 2], [10, 4]), [3, 6], 'pfnacc');
eq(now(0x8e, [5, 2], [10, 4]), [3, 14], 'pfpnacc');
eq(now(0xbb, [0, 0], [7, 8]), [8, 7], 'pswapd');
const cmpU = (sfx, a, b) => { f32(mm(2)).set(a); f32(mm(1)).set(b); run([0x0f, 0x0f, 0xd1, sfx]); return Array.from(u32(mm(2))); };
eq(cmpU(0x90, [2, 1], [1, 2]), [0xffffffff, 0], 'pfcmpge');
eq(cmpU(0xa0, [1, 3], [1, 2]), [0, 0xffffffff], 'pfcmpgt');
eq(cmpU(0xb0, [1, 3], [1, 2]), [0xffffffff, 0], 'pfcmpeq');
f32(mm(1)).set([3.9e9, -2.9]); run([0x0f, 0x0f, 0xd1, 0x1d]); eq(Array.from(u32(mm(2))), [0x7fffffff, 0xfffffffe], 'pf2id 飽和與截斷');
f32(mm(1)).set([70000, -1.9]); run([0x0f, 0x0f, 0xd1, 0x1c]); eq(Array.from(u32(mm(2))), [32767, 0xffffffff], 'pf2iw');
eq(nowU(0x0d, [0, 0], [5, 0xfffffffd]).map(String), Array.from(u32(new Uint8Array(new Float32Array([5, -3]).buffer))).map(String), 'pi2fd');
eq(nowU(0x0c, [0, 0], [0x0001ffff, 2]), Array.from(u32(new Uint8Array(new Float32Array([-1, 2]).buffer))), 'pi2fw 只用低字組');
eq(nowU(0xbf, [0x01ff0203, 0], [0x02000103, 0]), [0x02800203, 0], 'pavgusb');
eq(nowU(0xb7, [0x7fff4000, 0], [0x7fff4000, 0]), [0x3fff1000, 0], 'pmulhrw');
// 倒數／平方根倒數的標準迭代序列要收斂到 1/b 與 1/√b
for (const b of [1, 3, 7.5, 1000, 0.01]) {
  f32(mm(0)).set([b, b]);
  run([0x0f, 0x0f, 0xc8, 0x96]);                       // pfrcp mm1, mm0
  run([0x0f, 0x0f, 0xc1, 0xa6]);                       // pfrcpit1 mm0, mm1
  run([0x0f, 0x0f, 0xc1, 0xb6]);                       // pfrcpit2 mm0, mm1
  assert(Math.abs(f32(mm(0))[0] * b - 1) < 1e-6, '1/' + b);
  f32(mm(0)).set([b, b]);
  run([0x0f, 0x0f, 0xc8, 0x97]);                       // pfrsqrt mm1, mm0
  run([0x0f, 0x6f, 0xd1]);                             // movq mm2, mm1
  run([0x0f, 0x0f, 0xc9, 0xb4]);                       // pfmul mm1, mm1
  run([0x0f, 0x0f, 0xc8, 0xa7]);                       // pfrsqit1 mm1, mm0
  run([0x0f, 0x0f, 0xca, 0xb6]);                       // pfrcpit2 mm1, mm2
  assert(Math.abs(f32(mm(1))[0] * Math.sqrt(b) - 1) < 1e-6, '1/√' + b);
}
// MMX 暫存器和 XMM 暫存器互相獨立
xmm(2).fill(0x11); mm(2).fill(0x22); mm(1).fill(1); run([0x0f, 0xfc, 0xd1]);
eq([xmm(2)[0], xmm(2)[15], mm(2)[0]], [0x11, 0x11, 0x23], 'mm2 與 xmm2 分開');

// ── SHA-1／SHA-256：用指令做完整壓縮，對 node 的結果 ──
const msg = Buffer.from('The quick brown fox jumps over the lazy dog');
const block = Buffer.alloc(64); msg.copy(block); block[msg.length] = 0x80; block.writeUInt32BE(msg.length * 8, 60);
const W = Array.from({ length: 16 }, (_, i) => block.readUInt32BE(4 * i));
{
  const K = []; let p = 2; const frac = (x) => Math.floor((x - Math.floor(x)) * 4294967296) >>> 0;
  while (K.length < 64) { let prime = true; for (let q = 2; q * q <= p; q++) if (p % q === 0) prime = false; if (prime) K.push(frac(Math.cbrt(p))); p++; }
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = W.slice();
  // 訊息排程用 sha256msg1／msg2
  for (let t = 16; t < 64; t += 4) {
    u32(xmm(1)).set(w.slice(t - 16, t - 12)); u32(xmm(2)).set(w.slice(t - 12, t - 8));
    run([0x0f, 0x38, 0xcc, 0xca]);                     // sha256msg1 xmm1, xmm2
    const a = Array.from(u32(xmm(1))).map((v, i) => (v + w[t - 7 + i]) >>> 0);
    u32(xmm(1)).set(a); u32(xmm(2)).set(w.slice(t - 4, t));
    run([0x0f, 0x38, 0xcd, 0xca]);                     // sha256msg2 xmm1, xmm2
    w.push(...u32(xmm(1)));
  }
  u32(xmm(1)).set([H[5], H[4], H[1], H[0]]);           // ABEF
  u32(xmm(2)).set([H[7], H[6], H[3], H[2]]);           // CDGH
  for (let t = 0; t < 64; t += 4) {
    const wk = [0, 1, 2, 3].map((i) => (w[t + i] + K[t + i]) >>> 0);
    u32(xmm(0)).set(wk); run([0x0f, 0x38, 0xcb, 0xd1]);             // rnds2 xmm2, xmm1
    u32(xmm(0)).set([wk[2], wk[3], 0, 0]); run([0x0f, 0x38, 0xcb, 0xca]);   // rnds2 xmm1, xmm2
  }
  const x = u32(xmm(1)), y = u32(xmm(2));
  const out = [x[3], x[2], y[3], y[2], x[1], x[0], y[1], y[0]].map((v, i) => (v + H[i]) >>> 0);
  eq(out.map((v) => v.toString(16).padStart(8, '0')).join(''), crypto.createHash('sha256').update(msg).digest('hex'), 'SHA-256');
}
{
  const H = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const rol = (v, k) => ((v << k) | (v >>> (32 - k))) >>> 0;
  const w = W.slice();
  for (let t = 16; t < 80; t += 4) {                   // msg1 → xor → msg2（元素順序：高位＝較早的字組）
    const rev = (i) => [w[i + 3], w[i + 2], w[i + 1], w[i]];
    u32(xmm(1)).set(rev(t - 16)); u32(xmm(2)).set(rev(t - 12)); run([0x0f, 0x38, 0xc9, 0xca]);
    const mid = rev(t - 8); u32(xmm(1)).set(Array.from(u32(xmm(1))).map((v, i) => (v ^ mid[i]) >>> 0));
    u32(xmm(2)).set(rev(t - 4)); run([0x0f, 0x38, 0xca, 0xca]);
    w.push(...Array.from(u32(xmm(1))).reverse());
  }
  u32(xmm(1)).set([H[3], H[2], H[1], H[0]]);
  let e = H[4], prevA = null;
  for (let t = 0; t < 80; t += 4) {
    u32(xmm(2)).set([w[t + 3], w[t + 2], w[t + 1], w[t]]);
    const abcd = u32(xmm(1)).slice();
    if (t === 0) u32(xmm(2))[3] = (u32(xmm(2))[3] + e) >>> 0;
    else { u32(xmm(3)).set([0, 0, 0, prevA]); run([0x0f, 0x38, 0xc8, 0xda]); xmm(2).set(xmm(3)); }   // sha1nexte xmm3, xmm2
    prevA = abcd[3];
    run([0x0f, 0x3a, 0xcc, 0xca, (t / 20) | 0]);        // sha1rnds4 xmm1, xmm2, f
  }
  const s = u32(xmm(1));
  const out = [s[3] + H[0], s[2] + H[1], s[1] + H[2], s[0] + H[3], rol(prevA, 30) + H[4]].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  eq(out, crypto.createHash('sha1').update(msg).digest('hex'), 'SHA-1');
}

// ── GFNI：和 AES 用的 GF(2^8) 乘法、反元素一致 ──
const gmul = (a, b) => { let p = 0; for (let i = 0; i < 8; i++) { if (b & 1) p ^= a; b >>= 1; a = ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff; } return p; };
xmm(2).fill(0x57); xmm(1).fill(0x83); run([0x66, 0x0f, 0x38, 0xcf, 0xd1]); eq(xmm(2)[0], 0xc1, 'gf2p8mulb {57}·{83}');
{
  const identity = [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01];   // byte[7-i] 取第 i 位元
  const id = Uint8Array.from({ length: 16 }, (_, i) => identity[i & 7]);
  const x = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 1) & 0xff);
  xmm(2).set(x); xmm(1).set(id); run([0x66, 0x0f, 0x3a, 0xce, 0xd1, 0x00]);
  eq(Array.from(xmm(2)), Array.from(x), 'gf2p8affineqb 單位矩陣');
  // AES S-box ＝ 仿射矩陣(反元素) ^ 0x63
  const sm = [0xf8, 0x7c, 0x3e, 0x1f, 0x8f, 0xc7, 0xe3, 0xf1];
  xmm(2).set(x); xmm(1).set(Uint8Array.from({ length: 16 }, (_, i) => sm[i & 7])); run([0x66, 0x0f, 0x3a, 0xcf, 0xd1, 0x63]);
  const s1 = xmm(2)[0];
  let inv = 0; for (let b = 1; b < 256; b++) if (gmul(x[0], b) === 1) inv = b;
  const rl = (v, k) => ((v << k) | (v >> (8 - k))) & 0xff;
  eq(s1, inv ^ rl(inv, 1) ^ rl(inv, 2) ^ rl(inv, 3) ^ rl(inv, 4) ^ 0x63, 'gf2p8affineinvqb 組出 AES S-box');
}

// ── MOVBE、ADCX／ADOX、SSE4a ──
cpu.dv.setUint32(D, 0x11223344, true);
run([0x0f, 0x38, 0xf0, 0x05, 0, 0x20, 0, 0]); eq(cpu.S[0] >>> 0, 0x44332211, 'movbe 載入');
run([0x0f, 0x38, 0xf1, 0x05, 0, 0x20, 0, 0]); eq(cpu.dv.getUint32(D, true), 0x11223344, 'movbe 存出');
for (const [code, slot] of [[[0x66, 0x0f, 0x38, 0xf6, 0xc1], 10], [[0xf3, 0x0f, 0x38, 0xf6, 0xc1], 11]]) {
  cpu.S[0] = -1; cpu.S[1] = 0; cpu.S[10] = 0; cpu.S[11] = 0; cpu.S[slot] = 1; run(code);
  eq([cpu.S[0], cpu.S[slot], cpu.S[slot === 10 ? 11 : 10]], [0, 1, 0], 'adcx／adox 只動自己的旗標');
}
new BigUint64Array(xmm(1).buffer, xmm(1).byteOffset, 2)[0] = 0x1122334455667788n;
run([0x66, 0x0f, 0x78, 0xc1, 16, 8]); eq(new BigUint64Array(xmm(1).buffer, xmm(1).byteOffset, 2)[0], 0x6677n, 'extrq 取 16 位元、位移 8');

// ── 堆疊與 16 位元形式 ──
{
  const S = cpu.S, dw = (a) => cpu.dv.getUint32(a, true), at = 0x30000;
  S[4] = at; S[5] = at + 0x100; cpu.dv.setUint32(at + 0xfc, 0xaaaa, true);
  cpu.flushCache(); cpu.dcache.clear();
  new Uint8Array(cpu.buf, PROG, 8).set([0xc8, 8, 0, 2, 0xf4]);   // enter 8, 2（f4 之前停）
  cpu.stepExt(cpu.decodeAt(PROG), PROG, PROG + 4); n++;
  eq([S[5], S[4], dw(at - 4), dw(at - 8), dw(at - 12)], [at - 4, at - 20, at + 0x100, 0xaaaa, at - 4], 'enter 巢狀層級 2');
  S[4] = at; S[5] = at + 0x40; S[0] = 0x12345678; cpu.dv.setUint16(at + 0x40, 0xbeef, true); S[5] = at + 0x40;
  cpu.stepExt((new Uint8Array(cpu.buf, PROG, 4).set([0x66, 0xc9]), cpu.dcache.clear(), cpu.decodeAt(PROG)), PROG, PROG + 2); n++;
  eq([S[4], S[5] & 0xffff], [at + 0x42, 0xbeef], 'leavew');
  S[4] = at; S[0] = 0x1234abcd; run([0x66, 0x50, 0x66, 0x8f, 0x05, 0, 0x20, 0, 0]); eq(cpu.dv.getUint16(D, true), 0xabcd, 'pop word [mem]');
  S[0] = 0x11110000; S[1] = 0x22223333; run([0x66, 0x8d, 0x41, 0x01]); eq(S[0] >>> 0, 0x11113334, 'lea ax');
  S[0] = 7; run([0x82, 0xc0, 0x05]); eq(S[0], 12, '82 別名');
  // fld1／fldpi → fnsave（16 位元）→ frstor（16 位元）→ 加總後存出
  run([0xdb, 0xe3, 0xd9, 0xe8, 0xd9, 0xeb, 0x66, 0xdd, 0x35, 0, 0x20, 0, 0, 0x66, 0xdd, 0x25, 0, 0x20, 0, 0, 0xde, 0xc1, 0xdd, 0x1d, 0, 0x21, 0, 0]);
  eq(cpu.dv.getFloat64(0x2100, true), Math.PI + 1, '16 位元 fnsave／frstor 往返');
}

// ── 十進位調整：和十進位算術窮舉比對 ──
const bcd = (v) => ((v / 10 | 0) << 4) | (v % 10);
const two = (code, al) => { cpu.S[0] = al; cpu.S[1] = 0; run(code); return cpu.S[0]; };
for (let a = 0; a < 100; a++) for (let b = 0; b < 100; b += 1) {
  if ((a * 100 + b) % 3) continue;
  cpu.S[1] = bcd(b); cpu.S[0] = bcd(a); run([0x00, 0xc8, 0x27]);   // add al,cl；daa
  eq([cpu.S[0] & 0xff, cpu.S[10]], [bcd((a + b) % 100), a + b >= 100 ? 1 : 0], 'daa ' + a + '+' + b);
  cpu.S[1] = bcd(b); cpu.S[0] = bcd(a); run([0x28, 0xc8, 0x2f]);   // sub al,cl；das
  eq([cpu.S[0] & 0xff, cpu.S[10]], [bcd((a - b + 100) % 100), a < b ? 1 : 0], 'das ' + a + '-' + b);
}
for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) {
  cpu.S[1] = b; cpu.S[0] = a; run([0x00, 0xc8, 0x37]);             // add al,cl；aaa
  eq([cpu.S[0] & 0xffff, cpu.S[10]], [(a + b >= 10 ? 0x100 : 0) | ((a + b) % 10), a + b >= 10 ? 1 : 0], 'aaa ' + a + '+' + b);
  cpu.S[1] = b; cpu.S[0] = 0x200 | a; run([0x28, 0xc8, 0x3f]);     // sub al,cl；aas
  eq([cpu.S[0] & 0xffff, cpu.S[10]], [((a < b ? 1 : 2) << 8) | ((a - b + 10) % 10), a < b ? 1 : 0], 'aas ' + a + '-' + b);
}
for (let v = 0; v < 256; v++) { eq(two([0xd4, 10], v) & 0xffff, ((v / 10 | 0) << 8) | (v % 10), 'aam'); eq(two([0xd5, 10], ((v % 10) << 8) | (v % 7)) & 0xffff, ((v % 10) * 10 + v % 7) & 0xff, 'aad'); }
// 半位元組轉十六進位字元的經典寫法：cmp al,10／sbb al,69h／das
for (let v = 0; v < 16; v++) { cpu.S[0] = v; run([0x3c, 10, 0x1c, 0x69, 0x2f]); eq(String.fromCharCode(cpu.S[0] & 0xff), v.toString(16).toUpperCase(), 'das 十六進位'); }

// ── rsqrt／rcp：相對誤差要在硬體保證的 1.5×2^-12 內 ──
for (const [op, fn] of [[0x52, (x) => 1 / Math.sqrt(x)], [0x53, (x) => 1 / x]]) for (const x of [0.001, 1, 2, 3, 1e6]) {
  f32(xmm(1)).set([x, x, x, x]); run([0x0f, op, 0xd1]);
  assert(Math.abs(f32(xmm(2))[3] / fn(x) - 1) < 1.5 / 4096, 'rsqrt/rcp ' + x);
}
console.log('isa_ext_spec: ' + n + ' 次執行通過（3DNow!、SHA-1、SHA-256、GFNI、MOVBE、ADX、SSE4a、BCD、近似倒數）');
