// 效能基準矩陣：bench_static／bench_dyn × 模式（interp、jit（pageProt 開）、jit-nopp（pageProt 關））。
// 每個組合：stdout 必須與 WSL 原生（expected/）逐位元組相同（校驗和正確性）；報告每個基準的牆鐘時間、
// 相對直譯器的加速倍數，以及相對 WSL 原生的比值（牆鐘）。
// 用法（需先 sh build.sh、sh record_wsl.sh 於 WSL）：
//   node bench_run.js                 （快速規模 -d 16，預設模式全部）
//   node bench_run.js --full          （完整規模 -d 1；時間很長，請在背景執行）
//   node bench_run.js --variant bench_static --modes interp,jit
// 這不在預設回歸內（太慢）；計時只供參考，正確性（校驗和）才是通過與否的判準。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runElf } = require('../../linux_abi.js');

const DIR = __dirname;
const ROOTFS = path.join(DIR, '..', '..', '..', '..', '..', '..', 'ai-temp', 'g2-rootfs-dev');   // 動態變體需要的 /lib
const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const opt = (k, d) => (argv.indexOf(k) >= 0 ? argv[argv.indexOf(k) + 1] : d);
const FULL = flag('--full');
const SCALE = FULL ? 1 : 16;
const VARIANTS = opt('--variant', 'bench_static,bench_dyn').split(',');
const MODES = opt('--modes', 'interp,jit,jit-nopp').split(',');
const BENCHES = ['reduce', 'memops', 'image', 'fixmm', 'crypto', 'sort', 'strings', 'hash'];
const MAX_INSTR = 1e12;
// 提交上限（memBytes）：基準的配置總量超過預設的 8 MiB，需放寬（完整規模約 200 MiB，留餘裕到 1 GiB）。
const COMMIT = 1024 * 1024 * 1024;

const MODE_OPTS = {
  'interp': { jit: false, pageProt: true },
  'jit': { jit: true, pageProt: true, threshold: 2 },
  'jit-nopp': { jit: true, pageProt: false, threshold: 2 },
};

// 唯讀 /lib（動態變體用）；其餘路徑一律不存在。
function rootFs() {
  return {
    files: new Map(),
    read: (p) => {
      if (!p.startsWith('/lib/')) return null;
      try { return new Uint8Array(fs.readFileSync(path.join(ROOTFS, p))); } catch (e) { return null; }
    },
    write: () => {},
    exists: (p) => p.startsWith('/lib/') && fs.existsSync(path.join(ROOTFS, p)),
  };
}

const nativeWall = (variant) => {
  let total = 0;
  const per = {};
  const f = path.join(DIR, 'expected', variant + '.d' + SCALE + '.err');
  if (!fs.existsSync(f)) return { per, total: 0 };   // .err（計時）不進 repo；缺了就記 0
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = /^(\w+) wall=(\d+)$/.exec(line);
    if (m) { per[m[1]] = Number(m[2]); total += Number(m[2]); }
  }
  return { per, total };
};

const results = [];
for (const v of VARIANTS) {
  const elf = fs.readFileSync(path.join(DIR, v));
  const expOut = fs.readFileSync(path.join(DIR, 'expected', v + '.d' + SCALE + '.out'), 'latin1');
  const native = nativeWall(v);
  for (const m of MODES) {
    const o = MODE_OPTS[m];
    const t0 = Date.now();
    const r = runElf(elf, Object.assign({
      args: ['-d', String(SCALE)], argv0: v, fs: rootFs(), cwd: '/', env: ['LD_LIBRARY_PATH=/lib'],
      maxInstructions: MAX_INSTR, memBytes: COMMIT, stdin: new Uint8Array(0),
    }, o));
    const wall = Date.now() - t0;
    const out = Buffer.from(r.stdout).toString('latin1');
    const ok = r.error === null && r.exitCode === 0 && out === expOut;
    const per = {};
    for (const line of Buffer.from(r.stderr).toString('latin1').split('\n')) {
      const mm = /^(\w+) wall=(\d+)$/.exec(line);
      if (mm) per[mm[1]] = Number(mm[2]);
    }
    results.push({ variant: v, mode: m, ok, error: r.error, exitCode: r.exitCode, wall, per, native });
    console.log(`${v} ${m}: ${ok ? 'checksums OK' : 'MISMATCH'} total=${wall}ms native=${native.total}ms ratio=${(wall / native.total).toFixed(0)}x${ok ? '' : ' error=' + r.error}`);
    if (!ok) console.log('--- expected\n' + expOut + '--- got\n' + out);
  }
}

// 表格：每個基準的牆鐘（ms）、相對 interp 的加速倍數
console.log('\n基準（牆鐘 ms；加速＝interp／該模式）');
for (const v of VARIANTS) {
  const rows = results.filter((x) => x.variant === v);
  if (!rows.length) continue;
  const interp = rows.find((x) => x.mode === 'interp');
  console.log(`\n${v}  (WSL 原生 ${rows[0].native.total} ms)`);
  console.log('| 基準 | ' + MODES.join(' | ') + ' | 原生 |');
  console.log('|---|' + MODES.map(() => '---').join('|') + '|---|');
  for (const b of BENCHES) {
    const cells = MODES.map((m) => {
      const x = rows.find((y) => y.mode === m);
      if (!x || x.per[b] === undefined) return '—';
      const sp = interp && interp.per[b] ? (interp.per[b] / Math.max(1, x.per[b])).toFixed(2) + '×' : '';
      return `${x.per[b]} ${sp}`.trim();
    });
    console.log(`| ${b} | ${cells.join(' | ')} | ${rows[0].native.per[b] ?? '—'} |`);
  }
}
const bad = results.filter((x) => !x.ok);
console.log(`\nbench: ${results.length - bad.length}/${results.length} 組合校驗和相同（規模 -d ${SCALE}）`);
if (bad.length) process.exitCode = 1;
