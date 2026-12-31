// SIMD 指令對硬體差分測試：直譯器與翻譯器的結果要和真實 CPU 逐位元相同。
// 一般執行：比對 simd_native_vectors.json 裡記下的硬體結果雜湊（不需要編譯器）。
// GEN=1：用 gcc（環境變數 CC，預設 gcc）在本機實跑，列出不一致的輸入與兩邊輸出，全部一致才重寫固定檔。
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const VEC = path.join(__dirname, 'simd_native_vectors.json');

// ── 指令清單 ──（ModRM 固定 d1：reg＝暫存器 2、rm＝暫存器 1；移位群組目標是暫存器 2）
const PFX = { '': [], 66: [0x66], f3: [0xf3], f2: [0xf2] };
const CASES = [];
const add = (pfx, op, { modrm = 0xd1, imm = null, rc = false, name } = {}) => {
  const code = [...PFX[pfx], 0x0f, ...op, modrm, ...(imm === null ? [] : [imm])];
  const hx = code.map((b) => b.toString(16).padStart(2, '0')).join(' ');
  CASES.push({ name: name || hx, code, mx: 0x1f80 });
  if (rc) for (const m of [0x3f80, 0x5f80, 0x7f80]) CASES.push({ name: (name || hx) + ' rc' + ((m >> 13) & 3), code, mx: m });
};
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
// 整數：MMX 與 XMM 兩種寬度
for (const op of [...range(0x60, 0x6b), 0x6f, ...range(0x74, 0x76), ...range(0xd1, 0xd5), ...range(0xd8, 0xdf), ...range(0xe0, 0xe5), ...range(0xe8, 0xef), ...range(0xf1, 0xf6), ...range(0xf8, 0xfe)]) { add('', [op]); add('66', [op]); }
add('66', [0x6c]); add('66', [0x6d]); add('f3', [0x6f]);
for (const pfx of ['', '66']) {
  add(pfx, [0xd7]); add(pfx, [0x6e]); add(pfx, [0x7e]); add(pfx, [0x7f]);
  for (const i of [0, 3, 5, 7]) { add(pfx, [0xc4], { imm: i }); add(pfx, [0xc5], { imm: i }); }
  for (const [op, subs] of [[0x71, [2, 4, 6]], [0x72, [2, 4, 6]], [0x73, pfx ? [2, 3, 6, 7] : [2, 6]]]) for (const s of subs) for (const i of [0, 1, 7, 15, 16, 31, 33, 63, 64, 200]) add(pfx, [op], { modrm: 0xc0 | (s << 3) | 2, imm: i });
}
for (const i of [0, 0x1b, 0x4e, 0xb1, 0xe4]) for (const pfx of ['', '66', 'f3', 'f2']) add(pfx, [0x70], { imm: i });
// 浮點
for (const pfx of ['', '66', 'f3', 'f2']) {
  add(pfx, [0x10]); add(pfx, [0x11]);
  for (const op of [0x51, 0x58, 0x59, 0x5c, 0x5e]) add(pfx, [op], { rc: pfx === '' || pfx === 'f3' });
  add(pfx, [0x5d]); add(pfx, [0x5f]); add(pfx, [0x5a], { rc: pfx === '66' || pfx === 'f2' });
  for (const i of range(0, 7)) add(pfx, [0xc2], { imm: i });
  add(pfx, [0x2a], { rc: pfx === '' || pfx === 'f3' }); add(pfx, [0x2c]); add(pfx, [0x2d], { rc: true });
}
for (const pfx of ['', '66']) { for (const op of [0x14, 0x15, 0x28, 0x29, 0x50, 0x54, 0x55, 0x56, 0x57, 0x2e, 0x2f]) add(pfx, [op]); for (const i of [0, 0x1b, 0x4e, 0xee]) add(pfx, [0xc6], { imm: i }); }
for (const pfx of ['', '66', 'f3']) add(pfx, [0x5b], { rc: pfx !== 'f3' });
for (const pfx of ['66', 'f2', 'f3']) add(pfx, [0xe6], { rc: pfx === 'f2' });
add('', [0x12]); add('', [0x16]); add('f3', [0x12]); add('f2', [0x12]); add('f3', [0x16]);
for (const pfx of ['66', 'f2']) { add(pfx, [0x7c]); add(pfx, [0x7d]); add(pfx, [0xd0]); }
add('f3', [0x7e]); add('66', [0xd6]); add('f2', [0xd6]); add('f3', [0xd6]);
// SSSE3／SSE4／AES／CRC32／POPCNT／PCLMUL
for (const op of [...range(0x00, 0x0b), 0x1c, 0x1d, 0x1e]) { add('', [0x38, op]); add('66', [0x38, op]); }
for (const op of [0x10, 0x14, 0x15, 0x17, ...range(0x20, 0x25), 0x28, 0x29, 0x2b, ...range(0x30, 0x35), ...range(0x37, 0x41), ...range(0xdb, 0xdf)]) add('66', [0x38, op]);
add('f2', [0x38, 0xf0]); add('f2', [0x38, 0xf1]); add('f3', [0xb8], { name: 'popcnt' });
for (const op of [0x08, 0x09, 0x0a, 0x0b]) for (const i of [0, 1, 2, 3, 4]) add('66', [0x3a, op], { imm: i, rc: i === 4 });
for (const op of [0x0c, 0x0d, 0x0e]) for (const i of [0, 1, 2, 5, 0xa5, 0xff]) add('66', [0x3a, op], { imm: i });
for (const i of [0, 1, 5, 8, 15, 16, 20, 31, 32, 200]) { add('', [0x3a, 0x0f], { imm: i }); add('66', [0x3a, 0x0f], { imm: i }); }
for (const op of [0x14, 0x15, 0x16, 0x17, 0x20, 0x22]) for (const i of [0, 1, 2, 3, 7, 15]) add('66', [0x3a, op], { imm: i });
for (const i of [0x00, 0x1d, 0x4e, 0x98, 0xf0, 0xff]) add('66', [0x3a, 0x21], { imm: i });
for (const op of [0x40, 0x41]) for (const i of [0x00, 0x11, 0x31, 0x72, 0xf1, 0xff]) add('66', [0x3a, op], { imm: i });
for (const i of range(0, 7)) add('66', [0x3a, 0x42], { imm: i });
for (const i of [0x00, 0x01, 0x10, 0x11]) add('66', [0x3a, 0x44], { imm: i });
for (const op of [0x60, 0x61, 0x62, 0x63]) for (const i of range(0, 127)) add('66', [0x3a, op], { imm: i });
for (const i of [0, 1, 0x1b, 0x80]) add('66', [0x3a, 0xdf], { imm: i });

// 進位旋轉（64 位元模式同編碼）：次數非 1 時 OF 未定義，不比
for (const [pre, op] of [[[], 0xc0], [[], 0xc1], [[0x66], 0xc1], [[], 0xd0], [[], 0xd1], [[0x66], 0xd1], [[], 0xd2], [[], 0xd3], [[0x66], 0xd3]]) {
  for (const sub of [2, 3]) for (const imm of op < 0xd0 ? [0, 1, 2, 7, 8, 9, 16, 17, 31, 33] : [null]) for (const cf of [0, 1]) {
    const code = [...pre, op, 0xc0 | (sub << 3) | 2, ...(imm === null ? [] : [imm])];
    const one = op === 0xd0 || op === 0xd1 || (imm !== null && (imm & 31) === 1);
    CASES.push({ name: 'rot ' + code.map((b) => b.toString(16)).join(' ') + ' cf' + cf, code, mx: 0x1f80, cf, fmask: one ? 0x801 : 0x001 });
  }
}

// ── 記憶體運算元形式：把 rm＝暫存器 1 換成 [esi+disp]（disp 指到輸入裡暫存器 1 原值的位置），並比對那 16 位元組 ──
{
  for (const [pfx, op] of [['', [0x13]], ['66', [0x13]], ['', [0x17]], ['66', [0x17]], ['', [0x2b]], ['66', [0x2b]], ['', [0xe7]], ['66', [0xe7]], ['f2', [0xf0]], ['66', [0x12]], ['66', [0x16]], ['66', [0x38, 0x2a]]]) add(pfx, op, { name: 'm ' + pfx + ' ' + op.join(' ') });
  const regOnly = (code) => { const k = code.indexOf(0x0f), b = code[k + 1], pre = k ? code[0] : 0; return b === 0x50 || b === 0xc5 || b === 0xd7 || b === 0xf7 || (b === 0xd6 && (pre === 0xf2 || pre === 0xf3)); };
  const mmxForm = (code) => { if (code[0] === 0x66 || code[0] === 0xf2 || code[0] === 0xf3) return false; const b = code[1], c = code[2]; if (b === 0x38) return c <= 0x1e; if (b === 0x3a) return c === 0x0f; return X_isMmx(b); };
  const X_isMmx = (b) => (b >= 0x60 && b <= 0x76) || b === 0x7e || b === 0x7f || b === 0xc4 || (b >= 0xd1 && b <= 0xfe && b !== 0xe6) || b === 0x2a;
  const extra = [];
  for (const c of CASES) {
    const at = c.code.indexOf(0xd1, c.code.indexOf(0x0f) + 2);
    if (at < 0 || c.code.indexOf(0x0f) < 0 || regOnly(c.code)) continue;
    const disp = mmxForm(c.code) ? 48 : 16;
    extra.push({ name: 'mem ' + c.name, code: [...c.code.slice(0, at), 0x56, disp, ...c.code.slice(at + 1)], mx: c.mx, mem: disp });
  }
  for (let i = CASES.length - 1; i >= 0; i--) if (CASES[i].name.startsWith('m ')) CASES.splice(i, 1);
  CASES.push(...extra);
}

// ── 輸入（80 位元組：xmm0 xmm1 xmm2 mm1 mm2 mxcsr eax ecx edx）──
let seed = 20261231;
const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const F32 = [0, 0x80000000, 0x3f800000, 0xbf800000, 0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000, 0x7f800001, 0x7fa12345, 1, 0x807fffff, 0x7f7fffff, 0x4effffff, 0x4f000000, 0xcf000000, 0x3f000000, 0x40200000, 0xc0200000, 0x33800000, 0x3f800001];
const F64 = [0n, 0x8000000000000000n, 0x3ff0000000000000n, 0xbff0000000000000n, 0x7ff0000000000000n, 0xfff0000000000000n, 0x7ff8000000000000n, 0x7ff0000000000001n, 1n, 0x7fefffffffffffffn, 0x41dfffffffc00000n, 0x41e0000000000000n, 0xc1e0000000000000n, 0x4004000000000000n, 0xbfe0000000000000n, 0x36a0000000000000n, 0x47efffffe0000000n, 0x3fb999999999999an];
const EDGE8 = [0, 1, 2, 0x7e, 0x7f, 0x80, 0x81, 0xfe, 0xff];
const INPUTS = 8;
const KINDS = [
  (b) => { for (let i = 0; i < b.length; i += 4) b.writeUInt32LE(rnd(), i); },
  (b) => { for (let i = 0; i < b.length; i += 4) b.writeUInt32LE(rnd() % 3 ? F32[rnd() % F32.length] : rnd(), i); },
  (b) => { for (let i = 0; i < b.length; i += 8) b.writeBigUInt64LE(rnd() % 3 ? F64[rnd() % F64.length] : (BigInt(rnd()) << 32n) | BigInt(rnd()), i); },
  (b) => { const fb = Buffer.alloc(4); for (let i = 0; i < b.length; i += 4) { fb.writeFloatLE((rnd() % 200000 - 100000) / 64 + (rnd() % 2 ? 0.5 : 0)); fb.copy(b, i); } },
  (b) => { for (let i = 0; i < b.length; i++) b[i] = EDGE8[rnd() % EDGE8.length]; },
  (b) => { for (let i = 0; i < b.length; i++) b[i] = rnd() % 9 === 0 ? 0 : 0x61 + (rnd() % 4); },   // 字串比對用：少數字元、偶爾 0
  (b) => { for (let i = 0; i < b.length; i++) b[i] = rnd() % 25 === 0 ? 0 : 0x61 + (rnd() % 2); },
  (b) => { b.fill(0); b.writeUInt32LE(rnd() % 70, 0); b.writeUInt32LE(rnd() % 70, 8); },           // 移位次數用
];
function makeInput(k, mx) {
  const b = Buffer.alloc(80); KINDS[k](b.subarray(0, 64));
  if (k === 7) { KINDS[0](b.subarray(0, 48)); b.fill(0, 16, 32); b.writeUInt32LE(rnd() % 70, 16); b.fill(0, 48, 56); b.writeUInt32LE(rnd() % 70, 48); }   // 來源運算元是小次數
  b.writeUInt32LE(mx, 64);
  b.writeInt32LE(rnd() % 2 ? (rnd() % 41) - 20 : rnd() | 0, 68); b.writeUInt32LE(rnd(), 72); b.writeInt32LE(rnd() % 2 ? (rnd() % 41) - 20 : rnd() | 0, 76);
  return b;
}
const inputsOf = (c, idx) => { seed = 20261231 ^ Math.imul(idx + 1, 2654435761); if (!seed) seed = 1; return Array.from({ length: INPUTS }, (_, k) => makeInput(k, c.mx)); };

// ── 模擬器端 ──
const ESP0 = 0x80000, MEMIN = 0x60000;
let PROG = 0x1000;   // 每個指令用不同位址（同一位址重複翻譯有次數上限）
const mk = (jit) => { const o = { memBytes: 1 << 20, jitThreshold: 1 }; if (jit) o.jitFactory = J.makeFactory(); return new X.X86Cpu(o); };
const interp = mk(false), jit = mk(true);
let compiled = false;
function prepare(cpu, code) {
  compiled = false;
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear(); if (cpu.badEips) cpu.badEips.clear();
  new Uint8Array(cpu.buf, PROG, 32).fill(0xc3); new Uint8Array(cpu.buf, PROG, code.length).set(code);
}
// 輸出 80 位元組：xmm0 xmm1 xmm2 mm1 mm2 eax ecx edx eflags（CF PF ZF SF OF）
function emulate(cpu, input, c) {
  const S = cpu.S; S.fill(0);
  const bytes = (slot, n) => new Uint8Array(cpu.buf, cpu.stateBase + 4 * slot, n);
  for (let r = 0; r < 3; r++) bytes(32 + 4 * r, 16).set(input.subarray(16 * r, 16 * r + 16));
  bytes(128 + 4, 8).set(input.subarray(48, 56)); bytes(128 + 8, 8).set(input.subarray(56, 64));
  S[26] = input.readUInt32LE(64); S[0] = input.readInt32LE(68); S[1] = input.readInt32LE(72); S[2] = input.readInt32LE(76);
  S[10] = c.cf || 0; S[4] = ESP0; cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, MEMIN, 80).set(input); S[6] = MEMIN;
  if (cpu === jit && !compiled) { cpu.tryCompile(PROG); compiled = true; }
  cpu.run(PROG);
  const out = Buffer.alloc(96);
  for (let r = 0; r < 3; r++) out.set(bytes(32 + 4 * r, 16), 16 * r);
  out.set(bytes(128 + 4, 8), 48); out.set(bytes(128 + 8, 8), 56);
  out.writeInt32LE(S[0], 64); out.writeInt32LE(S[1], 68); out.writeInt32LE(S[2], 72);
  out.writeUInt32LE((S[10] | (S[18] << 2) | (S[8] << 6) | (S[9] << 7) | (S[11] << 11)) & (c.fmask || 0x8c5), 76);
  if (c.mem) out.set(new Uint8Array(cpu.buf, MEMIN + c.mem, 16), 80);
  return out;
}

// ── 硬體端 ──
function native(all) {
  const os = require('os'), cp = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'simdgen-'));
  const fn = (c, i) => `static void f${i}(const unsigned char *in, unsigned char *out){__asm__ volatile(
"movdqu 0(%0),%%xmm0\\n movdqu 16(%0),%%xmm1\\n movdqu 32(%0),%%xmm2\\n movq 48(%0),%%mm1\\n movq 56(%0),%%mm2\\n ldmxcsr 64(%0)\\n movl 68(%0),%%eax\\n movl 72(%0),%%ecx\\n movl 76(%0),%%edx\\n pushq $${0x202 | (c.cf || 0)}\\n popfq\\n"
".byte ${c.code.join(',')}\\n"
"pushfq\\n popq %%rbx\\n andl $${c.fmask || 0x8c5},%%ebx\\n movl %%ebx,76(%1)\\n movdqu %%xmm0,0(%1)\\n movdqu %%xmm1,16(%1)\\n movdqu %%xmm2,32(%1)\\n movq %%mm1,48(%1)\\n movq %%mm2,56(%1)\\n movl %%eax,64(%1)\\n movl %%ecx,68(%1)\\n movl %%edx,72(%1)\\n emms\\n ${c.mem ? `movdqu ${c.mem}(%0),%%xmm0\\n movdqu %%xmm0,80(%1)\\n` : ''} pushq $0x1f80\\n ldmxcsr (%%rsp)\\n addq $8,%%rsp\\n"
::"S"(in),"D"(out):"rax","rbx","rcx","rdx","memory","cc","xmm0","xmm1","xmm2");}`;
  const src = '#include <stdio.h>\n#include <string.h>\n#include <fcntl.h>\n#include <io.h>\n' + CASES.map(fn).join('\n') +
    `\ntypedef void (*F)(const unsigned char*,unsigned char*);\nstatic F T[]={${CASES.map((_, i) => 'f' + i).join(',')}};\n` +
    `int main(){static unsigned char in[80] __attribute__((aligned(16))),out[96];_setmode(0,_O_BINARY);_setmode(1,_O_BINARY);for(int c=0;c<${CASES.length};c++)for(int k=0;k<${INPUTS};k++){if(fread(in,1,80,stdin)!=80)return 2;memset(out,0,96);T[c](in,out);fwrite(out,1,96,stdout);}return 0;}\n`;
  fs.writeFileSync(path.join(dir, 'g.c'), src);
  cp.execFileSync(process.env.CC || 'gcc', ['-O1', '-o', path.join(dir, 'g.exe'), path.join(dir, 'g.c')], { stdio: 'inherit' });
  const out = cp.execFileSync(path.join(dir, 'g.exe'), [], { input: Buffer.concat(all.flat()), maxBuffer: 1 << 28 });
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

const GEN = !!process.env.GEN;
const all = CASES.map(inputsOf);
const hw = GEN ? native(all) : null;
const stored = GEN ? {} : JSON.parse(fs.readFileSync(VEC, 'utf8'));
const hashes = {}, bad = [];
let n = 0;
for (let i = 0; i < CASES.length; i++) {
  const c = CASES[i], inputs = all[i];
  PROG = 0x1000 + 32 * i;
  for (const cpu of [interp, jit]) {
    const h = crypto.createHash('sha1');
    prepare(cpu, c.code);
    for (let k = 0; k < INPUTS; k++) {
      let out;
      try { out = emulate(cpu, inputs[k], c); } catch (e) { bad.push({ name: c.name, who: cpu === jit ? 'jit' : 'interp', err: String(e.message || e) }); break; }
      h.update(out); n++;
      if (GEN) {
        const want = hw.subarray((i * INPUTS + k) * 96, (i * INPUTS + k) * 96 + 96);
        if (!out.equals(want)) { bad.push({ name: c.name, who: cpu === jit ? 'jit' : 'interp', k, in: inputs[k].toString('hex'), got: out.toString('hex'), want: want.toString('hex') }); break; }
      }
    }
    const d = h.digest('hex').slice(0, 16);
    if (GEN) hashes[c.name] = d; else if (d !== stored[c.name]) bad.push({ name: c.name, who: cpu === jit ? 'jit' : 'interp', err: '與硬體結果不同（GEN=1 看細節）' });
  }
  assert.strictEqual(jit.stats.failed.length, 0, c.name + '：' + JSON.stringify(jit.stats.failed[0]));
}
if (bad.length) {
  const names = [...new Set(bad.map((b) => b.name))];
  console.log('不一致 ' + names.length + ' 個指令：' + names.slice(0, 60).join(' | '));
  for (const b of bad.slice(0, Number(process.env.SHOW || 3))) console.log(b);
  process.exit(1);
}
if (GEN) fs.writeFileSync(VEC, JSON.stringify(hashes, null, 0) + '\n');
console.log('simd_native_diff: ' + CASES.length + ' 個指令形式、' + n + ' 次執行，直譯器與翻譯器都等於硬體結果');
