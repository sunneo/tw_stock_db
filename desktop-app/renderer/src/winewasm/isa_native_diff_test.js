// 指令覆蓋的原生差分測試：同一段機器碼在 WSL 原生 Linux i386 執行（samples/isa/native_exec.c），
// 與直譯器、JIT 比較暫存器、有定義的旗標、資料區與錯誤訊號。
// 範圍（第一批）：66 前綴的 moffs16（a1／a3）、test ax,imm16（a9）、imul r16（69／6b）、
// 16 位元與 8 位元 mul／imul／div／idiv（f7／f6 群組）、fwait（9b）前綴、push／pop 段暫存器（06 07 0e 16 17 1e 1f）。
// 旗標比較只看該指令有定義的位元（mul／imul：CF、OF；div：不比；test：CF、PF、ZF、SF、OF）。
// 需要 WSL（Ubuntu-22.04）與 gcc -m32；不可用時整個測試會明確失敗，不會默默略過。
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');

const CODE = 0x20000, MEM = 0x21000, MEMBASE = 0x21080, ESP0 = 0x40000, MEM_LEN = 256;
const ITER = Number(process.env.ITER || 300);
const WSL_DISTRO = 'Ubuntu-22.04', WSL_BIN = '/home/user/isa-native/native_exec';

let seed = 777;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const u32 = () => ri(0x100000000) >>> 0;

// Windows 路徑 → WSL 路徑（C:\x\y → /mnt/c/x/y）
const toWsl = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (m, d) => '/mnt/' + d.toLowerCase());
const wsl = (args) => execFileSync('wsl', ['-d', WSL_DISTRO, '--', ...args], { stdio: 'pipe', maxBuffer: 64 << 20 });

function buildNative() {
  const src = toWsl(path.join(__dirname, 'samples', 'isa', 'native_exec.c'));
  try {
    wsl(['bash', '-c', `mkdir -p /home/user/isa-native && gcc -m32 -static -fno-pie -no-pie -O1 -o ${WSL_BIN} '${src}'`]);
  } catch (e) {
    throw new Error('無法在 WSL 編譯原生執行器（需要 gcc -m32）：' + String(e.stderr || e.message));
  }
}

function runNative(cases) {
  const inP = path.join(os.tmpdir(), 'isa_native_in.bin'), outP = path.join(os.tmpdir(), 'isa_native_out.bin');
  const REC = 4 + 16 + 32 + 4 + MEM_LEN;
  const buf = Buffer.alloc(4 + cases.length * REC);
  buf.writeUInt32LE(cases.length, 0);
  cases.forEach((c, i) => {
    const o = 4 + i * REC;
    buf.writeUInt32LE(c.code.length, o);
    Buffer.from(c.code).copy(buf, o + 4);
    for (let r = 0; r < 8; r++) buf.writeUInt32LE(c.regs[r] >>> 0, o + 20 + 4 * r);
    buf.writeUInt32LE(c.efl >>> 0, o + 52);
    Buffer.from(c.mem).copy(buf, o + 56);
  });
  fs.writeFileSync(inP, buf);
  wsl([WSL_BIN, toWsl(inP), toWsl(outP)]);
  const out = fs.readFileSync(outP);
  const res = [];
  let o = 0;
  for (let i = 0; i < cases.length; i++) {
    const v = []; for (let k = 0; k < 9; k++) v.push(out.readUInt32LE(o + 4 * k));
    o += 36;
    const mem = Array.from(out.subarray(o, o + MEM_LEN)); o += MEM_LEN;
    const sig = out.readUInt32LE(o); o += 4;
    res.push({ regs: v.slice(0, 8), efl: v[8], mem, sig });
  }
  return res;
}

function mkCpu(jit) {
  const opts = { memBytes: 1 << 20, jit: jit, threshold: 1, chain: jit };
  if (jit) opts.jitFactory = J.makeFactory();
  return new X.X86Cpu(opts);
}

function runEmu(cpu, c) {
  cpu.flushCache(); cpu.dcache.clear(); cpu.compileCount.clear();
  const bytes = c.code.concat([0xc3]);
  new Uint8Array(cpu.buf, CODE, bytes.length).set(bytes);
  cpu.S.fill(0);
  for (let r = 0; r < 8; r++) if (r !== 4) cpu.S[r] = c.regs[r] | 0;
  cpu.S[4] = ESP0;
  const f = c.efl;
  cpu.S[8] = (f >> 6) & 1; cpu.S[9] = (f >> 7) & 1; cpu.S[10] = f & 1; cpu.S[11] = (f >> 11) & 1; cpu.S[18] = (f >> 2) & 1;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  new Uint8Array(cpu.buf, MEM, MEM_LEN).set(c.mem);
  let err = null, sig = 0;
  try { cpu.run(CODE); } catch (e) { err = String((e && e.message) || e); sig = (e && e.sig) || 0; }
  const efl = (cpu.S[10] ? 1 : 0) | ((cpu.S[18] ? 1 : 0) << 2) | ((cpu.S[8] ? 1 : 0) << 6) | ((cpu.S[9] ? 1 : 0) << 7) | ((cpu.S[11] ? 1 : 0) << 11);
  return { err, sig, regs: Array.from(cpu.S.slice(0, 8)).map((x) => x >>> 0), efl, mem: Array.from(new Uint8Array(cpu.buf, MEM, MEM_LEN)) };
}

// 記憶體或暫存器的 modrm（reg 為欄位值）；記憶體以 EBX／ESI／EDI（都等於 MEMBASE）為基底
function modrmFor(reg, memOnly) {
  if (!memOnly && ri(2)) return [0xc0 | (reg << 3) | pick([0, 1, 2, 3, 5, 6, 7])];
  const base = pick([3, 6, 7]);
  if (ri(2)) return [0x40 | (reg << 3) | base, (ri(64) - 32) & 0xff];
  return [(reg << 3) | base];
}

const SEG_CODES = [[0x06, 0x07], [0x1e, 0x1f], [0x16, 0x17], [0x1e, 0x58], [0x06, 0x58], [0x16, 0x58], [0x0e, 0x58]];
const CATS = {
  moffs16: () => {
    const a = MEM + ri(MEM_LEN - 2);
    return { code: [0x66, pick([0xa1, 0xa3]), a & 0xff, (a >>> 8) & 0xff, (a >>> 16) & 0xff, (a >>> 24) & 0xff], fmask: 0 };
  },
  test16: () => ({ code: [0x66, 0xa9, ri(256), ri(256)], fmask: 0x8c5 }),
  imul16: () => {
    const reg = pick([0, 1, 2, 5]), m = modrmFor(reg, false);
    if (ri(2)) return { code: [0x66, 0x69, ...m, ri(256), ri(256)], fmask: 0x801 };
    return { code: [0x66, 0x6b, ...m, ri(256)], fmask: 0x801 };
  },
  mul16: () => {   // 66 f7 /4..7：DX:AX 的乘除（除數為 0 或商溢位時兩邊都要 SIGFPE）
    const sub = pick([4, 5, 6, 7]), m = modrmFor(sub, false);
    return { code: [0x66, 0xf7, ...m], fmask: sub < 6 ? 0x801 : 0, bias16: true };
  },
  mul8: () => {    // f6 /4..7：AX ÷ r/m8
    const sub = pick([4, 5, 6, 7]), m = modrmFor(sub, false);
    return { code: [0xf6, ...m], fmask: sub < 6 ? 0x801 : 0, bias8: true };
  },
  fwait: () => (ri(2)
    ? { code: [0x9b, 0x40], fmask: 0x8c4 }
    : { code: [0x9b, 0xd9, 0xe8, 0xdd, 0xd8], fmask: 0 }),
  // 段暫存器 push 之後 pop eax：高 16 位元是堆疊上原有的殘留值（兩邊不同），只比低 16 位元
  // 2e（CS 覆寫）加上讀取記憶體的形式（扁平模型，CS 基底為 0）。寫入 CS 段的形式不在這裡：原生會 #GP，解碼器直接拒絕
  csprefix: () => {
    const op = pick([0x8b, 0x03]), m = modrmFor(pick([0, 1, 2, 5]), true);
    return { code: [0x2e, op, ...m], fmask: op === 0x03 ? 0x8c5 : 0 };
  },
  segpush: () => { const code = pick(SEG_CODES); return { code, fmask: 0, lo16: code[code.length - 1] === 0x58 }; },
};

function makeCase(name) {
  const g = CATS[name]();
  const regs = [0, 1, 2, 3, 4, 5, 6, 7].map((r) => (r === 4 ? 0 : u32()));
  regs[3] = regs[6] = regs[7] = MEMBASE;
  if (g.bias16 && ri(2)) regs[2] = 0;            // 常見的不溢位情況（DX＝0）
  if (g.bias8 && ri(2)) regs[0] = ri(256);       // AX 的上半（AH）不影響 8 位元除法的被除數
  if (g.bias16 && ri(3) === 0) regs[0] = pick([0x7fff, 0x8000, 0xffff, 0]);
  return {
    name, code: g.code, fmask: g.fmask, lo16: !!g.lo16, regs, efl: u32() & 0x8c5,
    mem: Array.from({ length: MEM_LEN }, () => ri(256)),
  };
}

buildNative();
const cpuI = mkCpu(false), cpuJ = mkCpu(true);
const summary = {};
for (const name of Object.keys(CATS)) {
  const cases = Array.from({ length: ITER }, () => makeCase(name));
  const nat = runNative(cases);
  let ok = 0, faults = 0;
  cases.forEach((c, i) => {
    const label = name + ' #' + i + ' code ' + c.code.map((x) => x.toString(16).padStart(2, '0')).join(' ');
    const n = nat[i];
    const a = runEmu(cpuI, c), b = runEmu(cpuJ, c);
    for (const [tag, e] of [['interp', a], ['jit', b]]) {
      if (n.sig) {
        assert.strictEqual(e.sig, n.sig, label + ': ' + tag + ' fault differs (native sig ' + n.sig + ', emu ' + (e.err || 'no fault') + ')');
        continue;
      }
      assert.ok(!e.err, label + ': ' + tag + ' error where native runs: ' + e.err);
      for (let r = 0; r < 8; r++) {
        if (r === 4) continue;
        const mask = (r === 0 && c.lo16) ? 0xffff : 0xffffffff;
        assert.strictEqual((e.regs[r] & mask) >>> 0, (n.regs[r] & mask) >>> 0, label + ': ' + tag + ' reg ' + r);
      }
      assert.strictEqual(e.efl & c.fmask, n.efl & c.fmask, label + ': ' + tag + ' flags (mask ' + c.fmask.toString(16) + ')');
      assert.deepStrictEqual(e.mem, n.mem, label + ': ' + tag + ' memory');
    }
    if (n.sig) faults++; else ok++;
  });
  summary[name] = { ok, faults };
}
for (const [name, s] of Object.entries(summary)) {
  console.log('isa_native_diff ' + name + ': ' + s.ok + ' native == interp == jit (regs, flags, memory); ' + s.faults + ' with the same native fault signal');
}
