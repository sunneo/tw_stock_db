#!/usr/bin/env node
// 通用切片打包（可重現）：照「檔案清單」把任意檔案 gzip 後切成每片 ≤20 MB，寫出 manifest.json（fa-toolchain-slices v1）與切片。
// 與 scripts/clang-pack.js 用同一套 buildEntry／格式，瀏覽器端用 floating-assistant.js 的 _clangFetchSlices 下載、核對、合併。
//
// 用法：node scripts/slice-pack.js --spec <spec.json> --out <輸出資料夾> --base-url <資產資料夾的網址，結尾不含 /> [--slice-mb 20]
// spec.json：{ "files": [ { "src": "<本機路徑>", "path": "<沙盒內的相對路徑，例如 src/i_video.ll>" } ] }
// 項目 id＝path 把 "/" 換成 "__"（id 只能用 A-Za-z0-9._-）；manifest 的每個項目另有 path 欄位（呼叫端寫進沙盒用）。
// 不連網、不 push。
'use strict';
const fs = require('fs');
const path = require('path');
const { buildEntry, FORMAT, VERSION } = require('./clang-slice.js');

function idOf(p) {
    const id = p.split('/').join('__');
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) throw new Error('路徑轉成 id 後不合法（只能用 A-Za-z0-9._-，且 80 字元以內）：' + p);
    return id;
}

function packSpec(spec, outDir, baseUrl, sliceBytes) {
    if (!spec || !Array.isArray(spec.files) || !spec.files.length) throw new Error('spec 沒有 files');
    const seen = new Set(); const items = [];
    fs.mkdirSync(outDir, { recursive: true });
    for (const f of spec.files) {
        if (!f || typeof f.src !== 'string' || typeof f.path !== 'string') throw new Error('spec 項目需要 src 與 path');
        if (f.path.startsWith('/') || f.path.split('/').includes('..')) throw new Error('path 不合法：' + f.path);
        const id = idOf(f.path);
        if (seen.has(id)) throw new Error('重複的 path：' + f.path);
        seen.add(id);
        const raw = fs.readFileSync(f.src);
        const { entry, partBufs } = buildEntry({ id, raw, sliceBytes });
        for (const p of partBufs) fs.writeFileSync(path.join(outDir, p.file), p.buf);
        items.push(Object.assign({ path: f.path }, entry));
    }
    const manifest = { format: FORMAT, version: VERSION, base_url: baseUrl, items };
    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
}

function main(argv) {
    const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
    const specFile = opt('--spec'), out = opt('--out'), baseUrl = opt('--base-url');
    if (!specFile || !out || !baseUrl) throw new Error('需要 --spec、--out、--base-url');
    const sliceBytes = Math.round(Number(opt('--slice-mb', '20')) * 1024 * 1024);
    if (!(sliceBytes > 0)) throw new Error('--slice-mb 必須是正數');
    const m = packSpec(JSON.parse(fs.readFileSync(specFile, 'utf8')), out, baseUrl.replace(/\/+$/, ''), sliceBytes);
    const raw = m.items.reduce((n, it) => n + it.decompressed.size, 0), gz = m.items.reduce((n, it) => n + it.archive.size, 0);
    console.log('完成：' + out + '（' + m.items.length + ' 個項目，' + m.items.reduce((n, it) => n + it.parts.length, 0) + ' 片，解壓後 ' + raw + ' 位元組，gzip ' + gz + ' 位元組）');
    return 0;
}

module.exports = { packSpec, idOf };

if (require.main === module) {
    try { process.exitCode = main(process.argv.slice(2)); }
    catch (e) { console.error('錯誤：' + (e && e.message ? e.message : e)); process.exitCode = 2; }
}
