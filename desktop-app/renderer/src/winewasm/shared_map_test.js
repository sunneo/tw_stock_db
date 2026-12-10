// MAP_SHARED 階段 1 測試：父子行程共用匿名 MAP_SHARED 頁，輪流自旋等旗標遞增計數器（samples/shared/pingpong.c）。
// 原生（WSL）結果 counter=400；直譯與 JIT 兩模式都必須得到相同輸出，且離開碼為 0。
// 若切換點同步失效（copy-in／copy-out 不做），父子會各自看不到對方的更新，直到指令上限（已於 scratch 副本驗證）。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');

const elf = fs.readFileSync(path.join(__dirname, 'samples', 'shared', 'pingpong.elf'));
const EXPECT = 'counter=400\n';

for (const jit of [false, true]) {
  const r = runElf(elf, { argv0: 'pingpong', jit, threshold: 2, chunk: 2000, maxInstructions: 3e8 });
  const out = Buffer.from(r.stdout).toString('latin1');
  assert.strictEqual(r.error, null, 'jit=' + jit + ': runtime error ' + r.error);
  assert.strictEqual(r.exitCode, 0, 'jit=' + jit + ': exit code');
  assert.strictEqual(out, EXPECT, 'jit=' + jit + ': output differs from native');
}
console.log('shared_map_test: MAP_SHARED ping-pong (fork, anonymous shared page) == native in interp and jit');
