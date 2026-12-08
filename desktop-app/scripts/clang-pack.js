#!/usr/bin/env node
// clang 套件打包（可重現）：把本機現有的 @yowasp/clang 工具鏈＋我們的覆蓋檔（scripts/clang-overlay/）
// 切成每片 ≤20 MB 的 .gz 片，輸出到 <輸出>/<版本>/，目錄結構與 vendor-assets 分支的 vendor/clang/<版本>/ 相同。
// 不下載任何東西、不 push。上傳由領導做（見輸出結尾的說明）。
//
// 用法：
//   node scripts/clang-pack.js [--src <套件 gen 資料夾>] [--pkg <套件根資料夾>] [--overlay <覆蓋檔資料夾>]
//                              [--out <輸出根資料夾>] [--slice-mb 20] [--base-url <網址>]
// 預設：
//   --src      ai-temp/clang-toolchain/yowasp-clang/x/package/gen
//   --pkg      ai-temp/clang-toolchain/yowasp-clang/x/package
//   --overlay  scripts/clang-overlay
//   --out      ai-temp/clang-pack        （實際寫到 <out>/vendor/clang/<版本>/）
//   --base-url https://raw.githubusercontent.com/sunneo/tw_stock_db/vendor-assets/vendor/clang/<版本>
//
// 產物：
//   <版本>/manifest.json            格式 fa-toolchain-slices v1（items 每項＝一個要放進 Cache Storage 的檔）
//   <版本>/<id>.gz.NNN              切片（每片 ≤ slice-mb）
//   <版本>/SHA256SUMS.txt           最後檔案（解壓後）的 sha256，給人核對
//
// 項目（items）：bundle.js、llvm.core{,2,3,4}.wasm、llvm-resources.tar（取自套件，與 floating-assistant.js 的 _clangFiles 相同），
// 外加 fa-overlay.tar（覆蓋檔：scripts/clang-overlay/ 內的檔案，以 ustar 打包，安裝時解到 /usr 的 include、share）。
// 可重現：同一份輸入＋同一個 Node 版本 → 位元組相同（ustar 固定 mtime=0、uid/gid=0；gzip level 9）。
'use strict';
const fs = require('fs');
const path = require('path');
const { buildEntry, FORMAT, VERSION, DEFAULT_SLICE_BYTES, sha256 } = require('./clang-slice.js');

const ROOT = path.resolve(__dirname, '..', '..');           // tw_stock_db
const DEFAULT_PKG = path.join(ROOT, 'ai-temp', 'clang-toolchain', 'yowasp-clang', 'x', 'package');
const DEFAULT_OVERLAY = path.join(__dirname, 'clang-overlay');
const DEFAULT_OUT = path.join(ROOT, 'ai-temp', 'clang-pack');
const REPO_BASE = 'https://raw.githubusercontent.com/sunneo/tw_stock_db/vendor-assets/vendor/clang';
const PACK_FILES = ['bundle.js', 'llvm.core.wasm', 'llvm.core2.wasm', 'llvm.core3.wasm', 'llvm.core4.wasm', 'llvm-resources.tar'];
const OVERLAY_TAR = 'fa-overlay.tar';
// 覆蓋檔一律一起放進 share/doc/fa-clang/（授權與來源證明），不放進 include 以外的系統路徑
const PROVENANCE = ['package.json', 'README.md'];

// ---------- ustar 寫入（最小實作，足夠打包一般檔案；固定 mtime=0、uid/gid=0，輸出可重現）----------
function tarHeader(name, size) {
    if (Buffer.byteLength(name) > 100) throw new Error('路徑太長（>100 位元組）：' + name);
    const h = Buffer.alloc(512, 0);
    const put = (off, len, str) => h.write(str, off, Math.min(len, Buffer.byteLength(str)), 'latin1');
    put(0, 100, name);
    put(100, 8, '0000644\0');
    put(108, 8, '0000000\0');
    put(116, 8, '0000000\0');
    put(124, 12, size.toString(8).padStart(11, '0') + '\0');
    put(136, 12, '00000000000\0');
    h.fill(0x20, 148, 156);                                   // 校驗和先當空白計算
    put(156, 1, '0');
    put(257, 6, 'ustar\0');
    put(263, 2, '00');
    put(265, 32, 'root');
    put(297, 32, 'root');
    let sum = 0; for (const b of h) sum += b;
    put(148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
    return h;
}
function buildUstar(files) {                                  // files: [{ name, data: Buffer }]（已排序）
    const parts = [];
    for (const f of files) {
        parts.push(tarHeader(f.name, f.data.length), f.data);
        const pad = (512 - (f.data.length % 512)) % 512;
        if (pad) parts.push(Buffer.alloc(pad, 0));
    }
    parts.push(Buffer.alloc(1024, 0));
    return Buffer.concat(parts);
}
function listFilesRec(dir, prefix = '') {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const rel = prefix ? prefix + '/' + ent.name : ent.name;
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...listFilesRec(abs, rel));
        else if (ent.isFile()) out.push({ name: rel, abs });
        else throw new Error('不支援的項目（非檔案、非資料夾）：' + abs);
    }
    return out;
}
function buildOverlayTar(overlayDir, pkgDir) {
    const files = listFilesRec(overlayDir).map((f) => ({ name: f.name, data: fs.readFileSync(f.abs) }));
    for (const p of PROVENANCE) {
        const abs = path.join(pkgDir, p);
        if (!fs.existsSync(abs)) throw new Error('找不到套件檔：' + abs);
        files.push({ name: 'share/doc/fa-clang/yowasp-clang/' + p, data: fs.readFileSync(abs) });
    }
    files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return buildUstar(files);
}

function parseArgs(argv) {
    const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
    return {
        src: path.resolve(opt('--src', path.join(DEFAULT_PKG, 'gen'))),
        pkg: path.resolve(opt('--pkg', DEFAULT_PKG)),
        overlay: path.resolve(opt('--overlay', DEFAULT_OVERLAY)),
        out: path.resolve(opt('--out', DEFAULT_OUT)),
        sliceMb: Number(opt('--slice-mb', '20')),
        baseUrl: opt('--base-url', null),
    };
}

function main(argv) {
    const o = parseArgs(argv);
    if (!(o.sliceMb > 0)) throw new Error('--slice-mb 必須是正數');
    const pkgJson = JSON.parse(fs.readFileSync(path.join(o.pkg, 'package.json'), 'utf8'));
    if (pkgJson.name !== '@yowasp/clang') throw new Error('套件不是 @yowasp/clang：' + pkgJson.name);
    const ver = pkgJson.version;
    const baseUrl = o.baseUrl || (REPO_BASE + '/' + ver);
    const dir = path.join(o.out, 'vendor', 'clang', ver);
    fs.mkdirSync(dir, { recursive: true });

    const sliceBytes = Math.round(o.sliceMb * 1024 * 1024);
    const inputs = PACK_FILES.map((name) => ({ id: name, raw: fs.readFileSync(path.join(o.src, name)) }));
    inputs.push({ id: OVERLAY_TAR, raw: buildOverlayTar(o.overlay, o.pkg) });

    const items = [];
    const sums = [];
    for (const it of inputs) {
        const { entry, partBufs } = buildEntry({ id: it.id, raw: it.raw, sliceBytes });
        for (const p of partBufs) fs.writeFileSync(path.join(dir, p.file), p.buf);
        items.push(entry);
        sums.push(sha256(it.raw) + '  ' + it.id + '  (' + it.raw.length + ' bytes; ' + entry.parts.length + ' 片)');
        console.log('pack ' + it.id + '：' + it.raw.length + ' → gzip ' + entry.archive.size + '，' + entry.parts.length + ' 片');
    }
    const manifest = {
        format: FORMAT,
        version: VERSION,
        package: '@yowasp/clang',
        package_version: ver,
        base_url: baseUrl,
        items,
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), sums.join('\n') + '\n');

    const totalParts = items.reduce((n, e) => n + e.parts.length, 0);
    const totalGz = items.reduce((n, e) => n + e.archive.size, 0);
    const totalRaw = inputs.reduce((n, e) => n + e.raw.length, 0);
    console.log('完成：' + dir);
    console.log('  項目 ' + items.length + '、片 ' + totalParts + '、解壓後合計 ' + totalRaw + ' 位元組、gzip 合計 ' + totalGz + ' 位元組（每片 ≤ ' + sliceBytes + '）');
    console.log('  base_url：' + baseUrl);
    return 0;
}

module.exports = { tarHeader, buildUstar, buildOverlayTar, PACK_FILES, OVERLAY_TAR, REPO_BASE };

if (require.main === module) {
    try { process.exitCode = main(process.argv.slice(2)); }
    catch (e) { console.error('錯誤：' + (e && e.message ? e.message : e)); process.exitCode = 2; }
}
