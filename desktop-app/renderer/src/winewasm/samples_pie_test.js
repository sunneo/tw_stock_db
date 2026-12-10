// G4 回歸：ET_DYN（PIE）動態主程式。主程式要載到非零基底（核心的 load bias 作法），ld.so 才能正確掃描 dynamic 段。
// 樣本 samples/pie/pie_hello.elf（編法見 samples/pie/build.sh），基準是 WSL 原生（samples/pie/expected/）。
// 客體的 /home/user/g2-glibc/lib/*（直譯器與 libc）從 ROOTFS/lib 讀取（與 samples_glibc_dyn_test.js 同一個 rootfs）。
// 用法：node samples_pie_test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');

const PIE = path.join(__dirname, 'samples', 'pie');
const ROOTFS = path.join(__dirname, '..', '..', '..', '..', 'ai-temp', 'g2-rootfs-dev');
const RUNTIME = '/home/user/g2-glibc/lib/';   // 樣本編譯時的直譯器目錄
const MAX_INSTR = 500000000;

if (!fs.existsSync(path.join(ROOTFS, 'lib', 'ld-linux.so.2'))) {
  throw new Error('rootfs 不存在：' + ROOTFS + '（見 wine-build/ 的建置說明）');
}

function fsRead(p) {
  let base = null;
  if (p.startsWith(RUNTIME)) base = path.join(ROOTFS, 'lib', p.slice(RUNTIME.length));
  else if (p.startsWith('/lib/')) base = path.join(ROOTFS, p);
  if (!base) return null;
  try { return new Uint8Array(fs.readFileSync(base)); } catch (e) { return null; }
}

const elf = new Uint8Array(fs.readFileSync(path.join(PIE, 'pie_hello.elf')));
const expOut = fs.readFileSync(path.join(PIE, 'expected', 'pie_hello.out'));
const expCode = parseInt(fs.readFileSync(path.join(PIE, 'expected', 'pie_hello.code'), 'utf8'), 10);

let ok = 0;
for (const jit of [false, true]) {
  const label = 'pie_hello' + (jit ? ' [jit]' : ' [interp]');
  const fsys = { read: fsRead, write: () => {}, exists: (p) => fsRead(p) !== null };
  const r = runElf(elf, { pageProt: process.env.PAGEPROT !== '0', args: [], stdin: new Uint8Array(0), jit, threshold: 2, maxInstructions: MAX_INSTR,
    argv0: 'pie_hello', fs: fsys, cwd: '/w', env: ['LD_LIBRARY_PATH=/lib'] });
  assert.strictEqual(r.error, null, label + ': ' + r.error);
  assert.strictEqual(r.exitCode, expCode, label + ': exit code');
  assert.ok(Buffer.from(r.stdout).equals(expOut),
    label + ': stdout differs\n--- expected\n' + expOut.toString('latin1') + '\n--- got\n' + Buffer.from(r.stdout).toString('latin1'));
  ok++;
}
console.log('samples_pie: ' + ok + ' runs passed (ET_DYN main at non-zero base; interp and jit, stdout and exit code equal to WSL-native)');
