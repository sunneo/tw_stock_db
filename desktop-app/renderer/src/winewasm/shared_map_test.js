// MAP_SHARED 階段 1 測試（samples/shared/）：
//  (a)(d) pingpong：fork 後父子用匿名 MAP_SHARED 頁輪流自旋，計數器 counter=400（原生 WSL 結果）。
//  (b)(c) filemap：檔案映射（O_CREAT＋ftruncate＋MAP_SHARED），子行程寫入後直接 exit，父行程 wait4 後
//         從映射與同一描述物件的 read() 都讀到子行程的寫入：mapped=42 flag=1 file=42。
//  (e)    exec_parent：子行程寫入共享頁後 execve 新映像 target；execve 前的寫入必須寫回（父行程讀到 9），
//         新映像印 target。輸出 target\nshared=9。
// 直譯與 JIT 兩模式都必須與原生輸出相同，離開碼 0。
// 若同步失效（不做 copy-in／copy-out），三者都會超時或讀到舊值（pingpong 已在 scratch 副本驗證）。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { runElf } = require('./linux_abi.js');

const DIR = path.join(__dirname, 'samples', 'shared');
const load = (name) => fs.readFileSync(path.join(DIR, name));

// 記憶體檔案系統：鍵為解析後的絕對路徑（例如 "/e_target"）。
function memFs(files) {
  const m = new Map(Object.entries(files));
  return {
    read: (p) => (m.has(p) ? m.get(p) : null),
    write: (p, b) => { m.set(p, Uint8Array.from(b)); },
    exists: (p) => m.has(p),
  };
}

const CASES = [
  { name: 'pingpong', elf: 'pingpong.elf', expect: 'counter=400\n', fs: () => memFs({}) },
  { name: 'filemap', elf: 'filemap.elf', expect: 'mapped=42 flag=1 file=42\n', fs: () => memFs({}) },
  { name: 'exec_parent', elf: 'exec_parent.elf', expect: 'target\nshared=9\n',
    fs: () => memFs({ '/e_target': new Uint8Array(load('e_target.elf')) }) },
];

for (const c of CASES) {
  for (const jit of [false, true]) {
    const r = runElf(load(c.elf), { argv0: c.name, jit, threshold: 2, chunk: 2000, maxInstructions: 3e8, fs: c.fs(), cwd: '/' });
    const out = Buffer.from(r.stdout).toString('latin1');
    assert.strictEqual(r.error, null, c.name + ' jit=' + jit + ': runtime error ' + r.error);
    assert.strictEqual(r.exitCode, 0, c.name + ' jit=' + jit + ': exit code');
    assert.strictEqual(out, c.expect, c.name + ' jit=' + jit + ': output differs from native');
  }
}
console.log('shared_map_test: pingpong (anon), filemap (file), exec_parent (execve) == native in interp and jit');
