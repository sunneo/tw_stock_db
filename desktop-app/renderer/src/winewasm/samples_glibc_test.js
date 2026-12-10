// G1 樣本：glibc 靜態 i386（WSL gcc -m32 -static，無 SSE）編出的程式（samples/glibc/）。
// 直譯與 wasm 翻譯的 stdout、結束碼、寫出的檔案（大小與 sha256）都必須與 WSL 原生執行（expected/）一致。
// 檔案系統是記憶體版（同 samples_fs_test.js）。用法：node samples_glibc_test.js
// ELF 用 samples/glibc/build.sh 編好；expected 用 samples/record_wsl.js 錄製（cases_glibc.json 的案例）。
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');
const { FIXTURES } = require('./samples/fixtures.js');

const SAMPLES = path.join(__dirname, 'samples');
const cases = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'cases_glibc.json'), 'utf8'));
const CWD = '/w';
const MAX_INSTR = 500000000;   // 上限：有迴圈 bug 時以錯誤結束，不會卡住
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function memFs() {
  const files = new Map();
  for (const [name, bytes] of Object.entries(FIXTURES)) files.set(CWD + '/files/' + name, new Uint8Array(bytes));
  return {
    files,
    read: (p) => (files.has(p) ? files.get(p) : null),
    write: (p, bytes) => { files.set(p, new Uint8Array(bytes)); },
    exists: (p) => files.has(p),
  };
}

let ok = 0;
for (const c of cases) {
  const elf = fs.readFileSync(path.join(SAMPLES, c.prog + '.elf'));
  const expOut = fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.out'));
  const expCode = parseInt(fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.code'), 'utf8'), 10);
  const expFile = c.out ? fs.readFileSync(path.join(SAMPLES, 'expected', c.name + '.file'), 'utf8').trim() : null;
  for (const jit of [false, true]) {
    const label = c.name + (jit ? ' [jit]' : ' [interp]');
    const fsys = memFs();
    const r = runElf(elf, { pageProt: process.env.PAGEPROT !== '0', args: c.args || [], stdin: new Uint8Array(0), jit, threshold: 2, maxInstructions: MAX_INSTR,
      argv0: path.basename(c.prog), fs: fsys, cwd: CWD });
    assert.strictEqual(r.error, null, label + ': ' + r.error);
    assert.strictEqual(r.exitCode, expCode, label + ': exit code');
    assert.ok(Buffer.from(r.stdout).equals(expOut),
      label + ': stdout differs\n--- expected\n' + expOut.toString('latin1') + '\n--- got\n' + Buffer.from(r.stdout).toString('latin1'));
    if (expFile !== null) {
      const key = CWD + '/' + c.out;
      if (expFile === 'absent') {
        assert.ok(!fsys.exists(key), label + ': output file must not be created');
      } else {
        const got = fsys.files.get(key);
        assert.ok(got, label + ': output file was not written');
        assert.strictEqual(got.length + ' ' + sha256(got), expFile, label + ': output file differs from WSL-native');
      }
    }
    ok++;
  }
}
console.log('samples_glibc: ' + ok + ' runs passed (' + cases.length + ' cases x interp/jit: stdout, exit code and written files byte-equal to WSL-native)');
