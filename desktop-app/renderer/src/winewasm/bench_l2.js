// node renderer/src/winewasm/bench_l2.js — L-M2 量測：同一份指令流在 直譯／wasm 翻譯／原生執行 下的時間，外加 JS 與 C -O2 參考。
// 單位：奈秒／客體指令（每個負載用直譯器數出來的動態指令數）。
// 持 ai-temp/fa-measure.lock（原子 mkdir，只刪自己建的）。每個後端 5 次試驗，每次至少約 200 ms，取中位數與範圍。
// 寫入 docs/BENCH.wasm-wine-l2.json。原生 asm 是「同一份機器碼」的原生執行；原生 C 是 gcc -O2 的等價 C（參考，不是同一份指令流）。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const X = require('./x86_subset.js');
const J = require('./x86_jit.js');
const W = require('./workloads.js');

const ROOT = path.join(__dirname, '..', '..', '..');                 // desktop-app
const AI_TEMP = path.join(ROOT, '..', 'ai-temp');                    // 倉庫根目錄下的 ai-temp（不進 git）
const LOCK = path.join(AI_TEMP, 'fa-measure.lock');
const OUT_DIR = path.join(AI_TEMP, 'wasm-wine-l2');
const GCC = 'C:/mingw32/bin/gcc.exe';
const TRIALS = 5, TRIAL_MS = 200;
const PROG = 0x1000, D = 0x4000, ESP0 = 0xf000, MEM = 1 << 20;

// ---- 鎖 ----
function acquire() {
  try { fs.mkdirSync(LOCK); } catch (e) {
    if (e.code === 'EEXIST') {
      // 鎖可能是檔案（別的工作寫的）或目錄（本腳本的格式）；讀到什麼就回報什麼，絕不刪除
      let who = '（無法讀取擁有者）';
      try { who = fs.statSync(LOCK).isDirectory() ? fs.readFileSync(path.join(LOCK, 'owner.txt'), 'utf8') : fs.readFileSync(LOCK, 'utf8'); } catch (_) { /* 忽略 */ }
      console.error('量測鎖被佔用，不量測：' + String(who).trim());
      process.exit(3);
    }
    throw e;
  }
  held = true;
  fs.writeFileSync(path.join(LOCK, 'owner.txt'), 'owner=wasm-wine-L-M2 bench pid=' + process.pid + ' ' + new Date().toISOString() + '\n');
}
let held = false;
function release() { if (!held) return; try { fs.unlinkSync(path.join(LOCK, 'owner.txt')); fs.rmdirSync(LOCK); } catch (e) { /* 已釋放 */ } }

// ---- 機器負載（量測前後各一次；取前後 2 秒各行程的 CPU 佔用） ----
function loadSnapshot() {
  const ps = `
$cores = (Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
$a = @{}; Get-Process | ForEach-Object { $a[$_.Id] = @{ n = $_.ProcessName; c = $_.CPU } }
Start-Sleep -Seconds 2
$rows = @()
Get-Process | ForEach-Object { if ($a.ContainsKey($_.Id)) { $d = ($_.CPU - $a[$_.Id].c) / 2 / $cores * 100; if ($d -gt 0.5) { $rows += [pscustomobject]@{ name = $_.ProcessName; pct = [math]::Round($d, 1) } } } }
$total = (Get-Counter '\\Processor(_Total)\\% Processor Time').CounterSamples[0].CookedValue
[pscustomobject]@{ cores = $cores; total_pct = [math]::Round($total, 1); busy = ($rows | Sort-Object pct -Descending | Select-Object -First 6) } | ConvertTo-Json -Depth 4 -Compress
`;
  const f = path.join(OUT_DIR, 'load_check.ps1');
  fs.writeFileSync(f, ps);
  const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8' });
  return JSON.parse(out.trim());
}

// ---- 客體（直譯／翻譯）----
function guestRun(cpu, code) {
  new Uint8Array(cpu.buf).set(code, PROG);
  cpu.S.fill(0);
  cpu.S[4] = ESP0;
  cpu.dv.setUint32(ESP0, X.HALT, true);
  return cpu.run(PROG);
}
function patchD(bytes, patches) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (const p of patches) dv.setUint32(p, D, true);
  return bytes;
}

function median(xs) { const s = xs.slice().sort((a, b) => a - b); return s[s.length >> 1]; }
function summarize(nsPerInstr) {
  const s = nsPerInstr.slice().sort((a, b) => a - b);
  return { median: median(s), min: s[0], max: s[s.length - 1], trials: s.map((x) => Math.round(x * 1000) / 1000) };
}

// 以毫秒為單位做一次呼叫的計時
function timeMs(fn) { const t0 = process.hrtime.bigint(); fn(); return Number(process.hrtime.bigint() - t0) / 1e6; }
function repsFor(oneRunMs) { return Math.max(1, Math.ceil(TRIAL_MS / Math.max(oneRunMs, 1e-4))); }

function main() {
  acquire();
  try {
    const started = new Date().toISOString();
    const loadBefore = loadSnapshot();
    fs.mkdirSync(OUT_DIR, { recursive: true });

    // 編譯原生執行器（同一支，gcc -m32 -O2）
    const runner = path.join(OUT_DIR, 'native_runner.exe');
    const src = path.join(__dirname, 'native_runner.c');
    execFileSync(GCC, ['-m32', '-O2', '-Wall', '-static', '-o', runner, src]);
    const gccVer = execFileSync(GCC, ['--version'], { encoding: 'utf8' }).split('\n')[0].trim();

    const workloads = W.makeWorkloads('bench');
    const report = { date: started, machine: { cpu: os.cpus()[0].model, logical: os.cpus().length, node: process.version, os: os.platform() + ' ' + os.arch() }, compilers: { native_runner: gccVer + ' -m32 -O2' }, trials: TRIALS, trial_ms_target: TRIAL_MS, load_before: loadBefore, workloads: {} };

    for (const w of workloads) {
      const { bytes, patches } = w.build(PROG);
      const code = patchD(Uint8Array.from(bytes), patches);
      const expect = w.expect | 0;

      // 1. 動態指令數（直譯器數一次）
      const cnt = new X.X86Cpu({ memBytes: MEM });
      guestRun(cnt, code);
      const count = cnt.stats.interp;
      const per = {};

      // 2. JS 參考（等價計算）
      const jsR = w.jsRun() | 0;
      if (jsR !== expect) throw new Error(w.name + ' JS 結果不對');
      let reps = repsFor(timeMs(() => w.jsRun()));
      per.js = summarize([0, 1, 2, 3, 4].map(() => {
        const ms = timeMs(() => { for (let r = 0; r < reps; r++) w.jsRun(); });
        return ms * 1e6 / (reps * count);
      }));

      // 3. 直譯器
      const ci = new X.X86Cpu({ memBytes: MEM });
      guestRun(ci, code);
      if ((ci.S[0] | 0) !== expect) throw new Error(w.name + ' 直譯結果不對');
      const oneI = timeMs(() => guestRun(ci, code));
      reps = repsFor(oneI);
      per.interp = summarize(Array.from({ length: TRIALS }, () => {
        const ms = timeMs(() => { for (let r = 0; r < reps; r++) guestRun(ci, code); });
        return ms * 1e6 / (reps * count);
      }));

      // 4. wasm 翻譯（先跑一輪讓熱區塊編好；編譯時間另記）
      const cj = new X.X86Cpu({ memBytes: MEM, jit: true, threshold: 50, jitFactory: J.makeFactory() });
      guestRun(cj, code);
      if ((cj.S[0] | 0) !== expect) throw new Error(w.name + ' JIT 結果不對');
      const compileMs = cj.stats.compileMs, failed = cj.stats.failed.length, blocks = Array.from(cj.blocks.values()).filter(Boolean).length;
      const oneJ = timeMs(() => guestRun(cj, code));
      reps = repsFor(oneJ);
      per.jit = summarize(Array.from({ length: TRIALS }, () => {
        const ms = timeMs(() => { for (let r = 0; r < reps; r++) guestRun(cj, code); });
        return ms * 1e6 / (reps * count);
      }));

      // 5. 原生 asm（同一份機器碼，由 native_runner 執行）
      const blob = path.join(OUT_DIR, w.name + '.bin');
      const hdr = Buffer.alloc(8 + 4 * patches.length);
      hdr.writeUInt32LE(code.length, 0); hdr.writeUInt32LE(patches.length, 4);
      patches.forEach((p, i) => hdr.writeUInt32LE(p, 8 + 4 * i));
      fs.writeFileSync(blob, Buffer.concat([hdr, Buffer.from(bytes)]));
      const runNative = (mode, args, n) => {
        const out = execFileSync(runner, [mode].concat(args, [String(n)]), { encoding: 'utf8' });
        const m = /RESULT (-?\d+) (\d+) (\d+)/.exec(out);
        if (!m) throw new Error('native output: ' + out);
        return { result: Number(m[1]), ns: Number(m[2]), reps: Number(m[3]) };
      };
      const cArgs = w.cArgs;
      const nativeCount = count;
      let r1 = runNative('asm', [blob], 1);
      if (r1.result !== expect) throw new Error(w.name + ' 原生 asm 結果不對：' + r1.result);
      const perRunNs = r1.ns;
      reps = Math.max(1, Math.ceil(TRIAL_MS * 1e6 / Math.max(perRunNs, 1)));
      per.native_asm = summarize(Array.from({ length: TRIALS }, () => {
        const r = runNative('asm', [blob], reps);
        return r.ns / (reps * nativeCount);
      }));

      // 6. 原生 C（gcc -O2 等價實作，同樣的參數）
      const cr1 = runNative('c', [w.name].concat(cArgs.map(String)), 1);
      if (cr1.result !== expect) throw new Error(w.name + ' 原生 C 結果不對：' + cr1.result);
      const cPerRun = cr1.ns;
      const cReps = Math.max(1, Math.ceil(TRIAL_MS * 1e6 / Math.max(cPerRun, 1)));
      per.native_c = summarize(Array.from({ length: TRIALS }, () => {
        const r = runNative('c', [w.name].concat(cArgs.map(String)), cReps);
        return r.ns / (cReps * nativeCount);
      }));

      report.workloads[w.name] = {
        params: w.params, instructions_per_run: count,
        jit_compile_ms: Math.round(compileMs * 100) / 100, jit_blocks: blocks, jit_failed: failed,
        ns_per_guest_instr: per,
      };
      console.log(w.name + ' 指令數 ' + count + '；原生asm ' + per.native_asm.median.toFixed(3) + '；原生C ' + per.native_c.median.toFixed(3) + '；JIT ' + per.jit.median.toFixed(3) + '；直譯 ' + per.interp.median.toFixed(2) + '；JS ' + per.js.median.toFixed(3) + ' ns/指令');
    }

    report.load_after = loadSnapshot();
    report.finished = new Date().toISOString();
    const dst = path.join(ROOT, 'docs', 'BENCH.wasm-wine-l2.json');
    fs.writeFileSync(dst, JSON.stringify(report, null, 2) + '\n');
    console.log('寫入 ' + dst);
  } finally {
    release();
  }
}

main();
