#!/usr/bin/env node
// 把外掛 assets/qemu 的系統檔切成 ≤20 MB 的片（GitHub raw 一個檔最多 100 MB），並更新 qemu-assets-list.js（檔名、大小、釘住的 sha256）。
// 用法：node scripts/qemu-assets-build.js <外掛的 assets/qemu> <輸出資料夾> [放片的網址]　　網址省略＝沿用清單裡的。只寫檔，不上傳。
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { ALL } = require('../qemu-guest.js');
const [src, out, url] = process.argv.slice(2), LIST = path.join(__dirname, '..', 'qemu-assets-list.js'), PART = 20 * 1024 * 1024, sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
if (!src || !out) { console.error('用法：node scripts/qemu-assets-build.js <assets/qemu> <輸出資料夾> [網址]'); process.exit(2); }
const old = fs.existsSync(LIST) ? require(LIST) : {}, files = {}; let total = 0; fs.mkdirSync(out, { recursive: true });
for (const n of ALL) {
  const b = fs.readFileSync(path.join(src, n)), parts = []; total += b.length;
  for (let i = 0; i * PART < b.length; i++) { const d = b.subarray(i * PART, (i + 1) * PART), file = n + '.' + String(i).padStart(3, '0'); fs.writeFileSync(path.join(out, file), d); parts.push({ file, size: d.length, sha256: sha(d) }); }
  files[n] = { size: b.length, sha256: sha(b), parts };
}
const version = JSON.parse(fs.readFileSync(path.join(src, 'qemu-assets.json'), 'utf8')).version;
fs.writeFileSync(LIST, '// 由 scripts/qemu-assets-build.js 產生：QEMU 系統檔的切片與釘住的 sha256。url 是空的＝還沒有放上去，不提供下載。\n"use strict";\nmodule.exports = ' + JSON.stringify({ version, url: url === undefined ? old.url || '' : url, files }, null, 1) + ';\n');
console.log(ALL.length + ' 個檔，' + (total / 1048576).toFixed(0) + ' MB → ' + out);
