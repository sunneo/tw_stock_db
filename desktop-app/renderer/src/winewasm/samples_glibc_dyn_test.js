// G2 樣本：動態連結的 i386 程式（PT_INTERP＋ld-linux.so.2＋libc.so.6）與 dlopen。
// 執行環境的 rootfs（ld-linux、libc 等）由 ai-temp/g2-rootfs-dev/lib 提供（不進 repo）；缺了就直接報錯。
// 直譯與 JIT 的 stdout、結束碼、寫出的檔案都必須與 WSL 原生（expected/，案例見 cases_glibc_dyn.json）一致。
// 用法：node samples_glibc_dyn_test.js
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');
const { FIXTURES } = require('./samples/fixtures.js');

const SAMPLES = path.join(__dirname, 'samples');
const ROOTFS = path.join(__dirname, '..', '..', '..', '..', 'ai-temp', 'g2-rootfs-dev');
const cases = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'cases_glibc_dyn.json'), 'utf8'));
const CWD = '/w';
const MAX_INSTR = 500000000;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

if (!fs.existsSync(path.join(ROOTFS, 'lib', 'ld-linux.so.2'))) {
  throw new Error('rootfs 不存在：' + ROOTFS + '（見 wine-build/ 的建置說明）');
}

// 記憶體版檔案系統：寫入的檔案在記憶體；讀取先看記憶體，再看 /lib（rootfs）與 /w（樣本目錄）。
function memFs() {
  const files = new Map();
  for (const [name, bytes] of Object.entries(FIXTURES)) files.set(CWD + '/files/' + name, new Uint8Array(bytes));
  const fromDisk = (p) => {
    let base = null;
    if (p.startsWith('/lib/')) base = path.join(ROOTFS, p);
    else if (p.startsWith(CWD + '/')) base = path.join(SAMPLES, p.slice(CWD.length + 1));
    if (!base) return null;
    try { return new Uint8Array(fs.readFileSync(base)); } catch (e) { return null; }
  };
  return {
    files,
    read: (p) => (files.has(p) ? files.get(p) : fromDisk(p)),
    write: (p, bytes) => { files.set(p, new Uint8Array(bytes)); },
    exists: (p) => files.has(p) || fromDisk(p) !== null,
  };
}

let ok = 0;
// 頁權限檢查（預設開）。PAGEPROT=0 時關閉：未映射／PROT_NONE 存取不 SIGSEGV，下列兩案例是預期差異（不比對）。
const PAGEPROT = process.env.PAGEPROT !== '0';
const DIVERGENT_WHEN_OFF = new Set(['gdyn-sig-fault', 'gdyn-sig-jitfault']);
let skippedDivergent = 0;
for (const c of cases) {
  if (!PAGEPROT && DIVERGENT_WHEN_OFF.has(c.name)) { skippedDivergent++; continue; }
  const elf = fs.readFileSync(path.join(SAMPLES, c.prog + '.elf'));
  const expOut = fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.out'));
  const expCode = parseInt(fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.code'), 'utf8'), 10);
  const expFile = c.out ? fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.file'), 'utf8').trim() : null;
  for (const jit of [false, true]) {
    const label = c.name + (jit ? ' [jit]' : ' [interp]');
    const fsys = memFs();
    const r = runElf(elf, { args: c.args || [], stdin: new Uint8Array(0), jit, threshold: 2, maxInstructions: MAX_INSTR,
      argv0: path.basename(c.prog), fs: fsys, cwd: CWD, env: ['LD_LIBRARY_PATH=/lib'], pageProt: PAGEPROT });
    assert.strictEqual(r.error, null, label + ': ' + r.error);
    assert.strictEqual(r.exitCode, expCode, label + ': exit code');
    // 測試鉤子：標了 expectRerun 的案例，JIT 執行必須真的走到回退重跑並取得精確錯誤（stats.rerunPrecise）
    if (c.expectRerun && jit) assert.ok(r.stats && r.stats.rerunPrecise >= 1, label + ': JIT fallback (rerun) path was not taken');
    assert.ok(Buffer.from(r.stdout).equals(expOut),
      label + ': stdout differs\n--- expected\n' + expOut.toString('latin1') + '\n--- got\n' + Buffer.from(r.stdout).toString('latin1'));
    if (expFile !== null) {
      const key = CWD + '/' + c.out;
      if (expFile === 'absent') {
        assert.ok(!fsys.files.has(key), label + ': output file must not be created');
      } else {
        const got = fsys.files.get(key);
        assert.ok(got, label + ': output file was not written');
        assert.strictEqual(got.length + ' ' + sha256(got), expFile, label + ': output file differs from WSL-native');
      }
    }
    ok++;
  }
}
console.log('samples_glibc_dyn: ' + ok + ' runs passed (' + cases.length + ' cases x interp/jit: stdout, exit code and written files byte-equal to WSL-native; pageProt ' + (PAGEPROT ? 'on' : 'off, ' + skippedDivergent + ' expected-divergence cases skipped') + ')');
