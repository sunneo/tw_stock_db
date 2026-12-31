// 全指令把關：32 位元使用者模式的每一種合法編碼，直譯器都要能執行、翻譯器都不能壞掉。
// 清單固定在 isa_coverage_vectors.gz（不需要反組譯器）。
// GEN=1：用 objdump（環境變數 OBJDUMP，預設 objdump）重新列舉並重寫清單。
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const VEC = path.join(__dirname, 'isa_coverage_vectors.gz');

// 刻意不支援的類別（一般 32 位元 Windows 程式碰不到）。新增排除要寫理由。
const EXCLUDED = [
  ['特權指令：使用者模式執行就是例外', /^(in|out|ins|outs|hlt|cli|sti|lgdt\w*|lidt\w*|sgdt\w*|sidt\w*|lldt|ltr|sldt|str|smsw|lmsw|invlpg|invd|wbinvd|wbnoinvd|clts|wrmsr|rdmsr|rdpmc|sysexit|sysret|rsm|invept|invvpid|invpcid|getsec|vm\w+|monitor|mwait|clac|stac|xsetbv|mov.*(cr|dr|db)\d)$/],
  ['故意產生例外的指令', /^(ud0|ud1|ud2|int1|icebp|into)$/],
  ['段選擇子與遠跳轉（扁平記憶體模型不用）', /^(jmpf|callf|retf|iret|lar|lsl|verr|verw|arpl|bound|les|lds|lss|lfs|lgs|sysenter|syscall|call far|jmp far)$/],
  ['16 位元指令指標：跳到低 64K，在 32 位元行程本來就是存取違規', /^(retw|retfw|iretw|callw|jmpw)$/],
  ['CPUID 不宣告的新指令集（AVX、AVX-512、記憶體保護與伺服器擴充、金鑰保管庫）', /^(v\w+|k[a-z]+[bwdq]|bnd\w+|xsave\w*|xrstor\w*|xgetbv|serialize|rdfsbase|wrfsbase|rdgsbase|wrgsbase|ptwrite|tpause|umonitor|umwait|clwb|cldemote|endbr\w+|incssp\w*|rdssp\w*|saveprevssp|rstorssp|setssbsy|clrssbsy|wrss\w*|wruss\w*|rdrand|rdseed|rdpid|senduipi|uiret|testui|clui|stui|hreset|enqcmd\w*|movdiri|movdir64b|aadd|aand|axor|aor|xresldtrk|aes\w*kl)$/],
];

function generate() {
  const cp = require('child_process'), os = require('os');
  const enc = [];
  const modrms = [];
  for (let r = 0; r < 8; r++) { modrms.push([0xc0 | (r << 3) | 1]); modrms.push([(r << 3) | 5, 0x00, 0x22, 0, 0]); }
  for (const pre of [[], [0x66], [0xf3], [0xf2]]) {
    for (const esc of [[], [0x0f]]) for (let op = 0; op < 256; op++) {
      if (!esc.length && (pre[0] === 0xf2 || pre[0] === 0xf3) && ![0xa4, 0xa5, 0xa6, 0xa7, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf, 0x90].includes(op)) continue;
      if (!esc.length && [0x0f, 0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65, 0x66, 0x67, 0xf0, 0xf2, 0xf3].includes(op)) continue;
      if (esc.length && (op === 0x38 || op === 0x3a || op === 0x0f)) continue;
      for (const m of modrms) enc.push([...pre, ...esc, op, ...m]);
    }
    for (const esc of [[0x0f, 0x38], [0x0f, 0x3a]]) for (let op = 0; op < 256; op++) for (const m of modrms) enc.push([...pre, ...esc, op, ...m]);
  }
  for (const m of modrms) for (let s = 0; s < 256; s++) enc.push([0x0f, 0x0f, ...m, s]);
  const W = 16, blob = Buffer.alloc(enc.length * W, 0x90);
  enc.forEach((e, i) => Buffer.from(e.concat([1, 2, 3, 4]).slice(0, 12)).copy(blob, i * W));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isacov-'));
  fs.writeFileSync(path.join(dir, 'c.bin'), blob);
  const dis = cp.execFileSync(process.env.OBJDUMP || 'objdump', ['-D', '-b', 'binary', '-mi386', '-M', 'intel', path.join(dir, 'c.bin')], { maxBuffer: 1 << 28 }).toString();
  fs.rmSync(dir, { recursive: true, force: true });
  const at = new Map();
  for (const l of dis.split('\n')) { const m = /^\s*([0-9a-f]+):\t[0-9a-f ]+\t(.*)$/.exec(l.replace('\r', '')); if (m && parseInt(m[1], 16) % W === 0) at.set(parseInt(m[1], 16) / W, m[2].trim()); }
  const out = [];
  enc.forEach((e, i) => {
    const full = at.get(i);
    if (!full || /\(bad\)/.test(full)) return;
    if (/^(data16|repz|repnz|rep|lock) /.test(full) && !/movs|cmps|stos|lods|scas/.test(full)) return;   // 無效前綴的組合
    const text = full.replace(/^(lock|rep|repz|repnz|data16|cs|ds|es|ss|fs|gs) /, '');
    let mn = text.split(/\s+/)[0];
    if (/^mov\b/.test(mn) && /\b(cr|dr|db)\d/.test(text)) mn = 'mov' + text.slice(text.search(/(cr|dr|db)\d/)).replace(/[^a-z0-9].*$/, '');
    if (/^(call|jmp)\s+0x[0-9a-f]+:/.test(text)) return;   // 遠呼叫／遠跳轉
    if (/\btr\d\b/.test(text)) return;   // 測試暫存器（386／486 特權）
    const o16 = e[0] === 0x66, ff = e[o16 ? 1 : 0] === 0xff ? (e[o16 ? 2 : 1] >> 3) & 7 : -1;
    if (ff === 3 || ff === 5 || (o16 && (ff === 2 || ff === 4))) return;   // ff /3 /5：遠轉移；66 ff /2 /4：16 位元指令指標
    if (EXCLUDED.some(([, re]) => re.test(mn))) return;
    out.push(e.map((b) => b.toString(16).padStart(2, '0')).join('') + ' ' + text.replace(/\s+/g, ' '));
  });
  fs.writeFileSync(VEC, zlib.gzipSync(out.join('\n'), { level: 9 }));
}

if (process.env.GEN) generate();
const list = zlib.gunzipSync(fs.readFileSync(VEC)).toString().split('\n').map((l) => { const i = l.indexOf(' '); return [l.slice(0, i).match(/../g).map((h) => parseInt(h, 16)), l.slice(i + 1)]; });
assert(list.length > 14000, '清單太短：' + list.length);

// 翻譯幾千個模組會耗盡 32 位元 node 的編譯記憶體：分成多個子行程跑（同時 2 個）
const PARTS = 32;
if (!process.env.PART) {
  const { spawn } = require('child_process');
  let next = 0, running = 0, total = 0, failed = false;
  const launch = () => {
    if (next >= PARTS || failed) { if (!running) { if (failed) process.exit(1); assert.strictEqual(total, list.length); console.log('isa_coverage: ' + total + ' 種編碼，直譯器全部可執行，翻譯器沒有失敗'); } return; }
    const k = next++; running++;
    let out = '';
    const c = spawn(process.execPath, ['--liftoff', '--no-wasm-tier-up', __filename], { env: Object.assign({}, process.env, { PART: k + '/' + PARTS, GEN: '' }) });
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => { running--; const m = /checked (\d+)/.exec(out); if (code !== 0 || !m) { failed = true; console.log(out.slice(0, 3000)); } else total += Number(m[1]); launch(); });
  };
  launch(); launch();
  return;
}
const D = 0x2200, ESP0 = 0x40000;
const interp = new X.X86Cpu({ memBytes: 1 << 20 });
const jit = new X.X86Cpu({ memBytes: 1 << 22, jitThreshold: 1, jitFactory: J.makeFactory() });
const reset = (cpu, prog, code) => {
  new Uint8Array(cpu.buf, prog, 32).fill(0xc3); new Uint8Array(cpu.buf, prog, code.length).set(code);
  cpu.S.fill(0); cpu.fpu = null; cpu.S[4] = ESP0;
  for (const r of [0, 1, 2, 3, 5, 6, 7]) cpu.S[r] = r === 1 ? 2 : D;
  cpu.S[26] = 0x1f80; cpu.dv.setUint32(ESP0, X.HALT, true); cpu.dv.setUint32(D, 3, true);
};
const UNSUP = /unsupported|unknown|not supported|not translated|尚未|不支援|unimplemented|unhandled/i;
const unsupported = [], broken = [];
const PART = process.env.PART.split('/').map(Number);
let n = 0;
list.forEach(([e, text], idx) => {
  if (idx % PART[1] !== PART[0]) return;
  const code = e.concat([1, 0, 0, 0]);
  n++;
  reset(interp, 0x1000, code); interp.dcache.clear();
  try { interp.runSlice(0x1000, 1); }
  catch (err) { const w = String((err && (err.detail || err.message)) || err); if (UNSUP.test(w)) { unsupported.push(text + '（' + w.slice(0, 60) + '）'); return; } }
  // 翻譯器：翻譯並執行一次；例外可以（未映射、除以零），但不能是內部錯誤或翻譯失敗
  reset(jit, 0x1000, code); jit.flushCache(); jit.dcache.clear(); jit.compileCount.clear(); if (jit.badEips) jit.badEips.clear(); jit.stats.failed.length = 0;
  try { jit.tryCompile(0x1000); jit.runSlice(0x1000, 1); }
  catch (err) { const w = String((err && (err.detail || err.message)) || err); if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError || err instanceof WebAssembly.CompileError || err instanceof WebAssembly.LinkError) broken.push(text + '（' + w.slice(0, 80) + '）'); }
  const f = jit.stats.failed[0];
  if (f && !UNSUP.test(String(f.why)) && !/compile limit/.test(String(f.why))) broken.push(text + '（翻譯失敗 ' + String(f.why).slice(0, 80) + '）');
});
assert.deepStrictEqual(unsupported.slice(0, 20), [], '直譯器不支援 ' + unsupported.length + ' 種');
assert.deepStrictEqual(broken.slice(0, 20), [], '翻譯器失敗 ' + broken.length + ' 種');
console.log('checked ' + n);
process.exit(0);
