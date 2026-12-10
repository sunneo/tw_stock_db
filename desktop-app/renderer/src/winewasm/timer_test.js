// 虛擬時間測試（samples/timer/）：多行程的睡眠與逾時順序必須與原生相同（直譯與 JIT）。
//  timer_order：兩個子行程 nanosleep 30ms（A）與 10ms（B），父行程做 CPU 計算 → B、A、done。
//  timer_poll：兩個子行程以 poll(NULL,0,ms) 逾時等待（30ms、10ms），父行程 CPU 計算 → B、A、done。
// 舊實作的 nanosleep 直接推進共用時鐘，順序會錯成 A、B；此測試即為回歸保護。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');

const DIR = path.join(__dirname, 'samples', 'timer');
const CASES = [
  { elf: 'timer_order.elf', expect: 'B\nA\ndone\n' },
  { elf: 'timer_poll.elf', expect: 'B\nA\ndone\n' },
];
for (const c of CASES) {
  for (const jit of [false, true]) {
    const r = runElf(fs.readFileSync(path.join(DIR, c.elf)), { argv0: c.elf, jit, threshold: 2, chunk: 2000, maxInstructions: 3e8 });
    const out = Buffer.from(r.stdout).toString('latin1');
    assert.strictEqual(r.error, null, c.elf + ' jit=' + jit + ': runtime error ' + r.error);
    assert.strictEqual(r.exitCode, 0, c.elf + ' jit=' + jit + ': exit code');
    assert.strictEqual(out, c.expect, c.elf + ' jit=' + jit + ': order differs from native');
  }
}
console.log('timer_test: nanosleep and poll timeouts across processes == native order in interp and jit');
