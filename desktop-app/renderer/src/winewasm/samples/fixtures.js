// 檔案系統樣本的固定輸入。record_wsl.js 把它們寫到 samples/files/（WSL 原生執行要讀真的檔案），
// samples_fs_test.js 則把同樣的位元組放進記憶體版的 fs。兩邊用的是同一份產生邏輯，輸入必定一致。
'use strict';

const TEXT = 'alpha\nbeta gamma\n\ndelta\n';

// 512 位元組，涵蓋 0..255 的各種值（含 0 與 0xff）。
function binBytes() {
  const b = new Uint8Array(512);
  for (let i = 0; i < 512; i++) b[i] = (i * 37 + (i >> 3)) & 0xff;
  return b;
}

// 1200003 位元組（超過 1 MiB、不是 64 KiB 的倍數）：用 LCG 產生，確定性。不進 git（見 files/.gitignore）。
function bigBytes() {
  const n = 1200003;
  const b = new Uint8Array(n);
  let x = 12345;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    b[i] = (x >>> 16) & 0xff;
  }
  return b;
}

const FIXTURES = {
  'hello.txt': new TextEncoder().encode(TEXT),
  'empty.txt': new Uint8Array(0),
  'bin.dat': binBytes(),
  'big.bin': bigBytes(),
};

module.exports = { FIXTURES };
