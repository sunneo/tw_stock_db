#!/usr/bin/env node
// 工具鏈「用到才下載」的切片／驗證工具（L0，開發者用；不連網、不下載任何東西）。
// 流程：pack＝gzip 壓縮 → 切成 N 位元組一片（預設 20 MB）→ 每片與整體各算 sha256，寫 manifest。
//       verify＝逐片核對大小與 sha256。
//       merge＝逐片核對後依序合併 → 核對合併後的 sha256 → gunzip → 核對解壓後的 sha256 → 寫出。
// 任何一步不符就失敗（以非零結束），不留下半成品（先寫 .partial 再改名）。
//
// 用法：
//   node scripts/clang-slice.js pack   <輸入檔> <輸出資料夾> --id <名稱> [--slice-mb 20] [--base-url <網址>]
//   node scripts/clang-slice.js verify <manifest.json> <片所在資料夾>
//   node scripts/clang-slice.js merge  <manifest.json> <片所在資料夾> <輸出檔>
//
// manifest 格式（format: "fa-toolchain-slices", version: 1）：
//   { format, version, base_url, items: [ { id, slice_bytes,
//       archive:      { size, sha256 },        // 合併後、解壓前（.gz）
//       decompressed: { size, sha256 },        // 解壓後（真正要用的檔案，例如 clang.tar）
//       parts:        [ { file, size, sha256 } ] } ] }
// 片的下載網址 = base_url + "/" + file。
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const FORMAT = 'fa-toolchain-slices';
const VERSION = 1;
const DEFAULT_SLICE_BYTES = 20 * 1024 * 1024;
const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_ID = /^[A-Za-z0-9._-]{1,80}$/;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// 把一段 Buffer 切成多片；回傳 [{ index, buf }]
function splitBuffer(buf, sliceBytes) {
    if (!(sliceBytes > 0)) throw new Error('sliceBytes 必須是正數');
    const out = [];
    for (let off = 0, i = 0; off < buf.length; off += sliceBytes, i++) {
        out.push({ index: i, buf: buf.subarray(off, Math.min(buf.length, off + sliceBytes)) });
    }
    if (!out.length) out.push({ index: 0, buf: Buffer.alloc(0) }); // 空檔也要有一片，manifest 才有東西可核對
    return out;
}

// 片檔名：<id>.gz.<三位數序號>（序號從 000 起，依序合併）
function partName(id, index) {
    return id + '.gz.' + String(index).padStart(3, '0');
}

// 由原始資料產生一個 manifest 項目與各片內容（純函式，不碰磁碟）
function buildEntry({ id, raw, sliceBytes = DEFAULT_SLICE_BYTES }) {
    if (!SAFE_ID.test(String(id || ''))) throw new Error('id 不合法：' + id);
    const gz = zlib.gzipSync(raw, { level: 9 });
    const parts = splitBuffer(gz, sliceBytes).map((p) => ({
        file: partName(id, p.index), size: p.buf.length, sha256: sha256(p.buf), buf: p.buf,
    }));
    return {
        entry: {
            id,
            slice_bytes: sliceBytes,
            archive: { size: gz.length, sha256: sha256(gz) },
            decompressed: { size: raw.length, sha256: sha256(raw) },
            parts: parts.map(({ file, size, sha256: h }) => ({ file, size, sha256: h })),
        },
        partBufs: parts,
    };
}

// 驗證一個 entry（純邏輯）。getPart(file) → Buffer 或 null（缺檔）。回傳 { ok, errors[] }
function verifyEntry(entry, getPart) {
    const errors = [];
    if (!entry || typeof entry !== 'object') return { ok: false, errors: ['項目不是物件'] };
    if (!SAFE_ID.test(String(entry.id || ''))) errors.push('id 不合法');
    if (!Array.isArray(entry.parts) || !entry.parts.length) errors.push('缺 parts');
    if (!entry.archive || !HEX64.test(entry.archive.sha256 || '')) errors.push('archive.sha256 格式不對');
    if (!entry.decompressed || !HEX64.test(entry.decompressed.sha256 || '')) errors.push('decompressed.sha256 格式不對');
    if (errors.length) return { ok: false, errors };
    const chunks = [];
    entry.parts.forEach((p, i) => {
        if (!p || typeof p.file !== 'string' || !(p.size > 0) || !HEX64.test(p.sha256 || '')) { errors.push('parts[' + i + '] 不合法'); return; }
        const buf = getPart(p.file);
        if (!buf) { errors.push('缺片：' + p.file); return; }
        if (buf.length !== p.size) { errors.push(p.file + ' 大小不符（預期 ' + p.size + '，實際 ' + buf.length + '）'); return; }
        if (sha256(buf) !== p.sha256) { errors.push(p.file + ' sha256 不符'); return; }
        chunks.push(buf);
    });
    if (errors.length) return { ok: false, errors };
    const gz = Buffer.concat(chunks);
    if (gz.length !== entry.archive.size) errors.push('合併後大小不符（預期 ' + entry.archive.size + '，實際 ' + gz.length + '）');
    else if (sha256(gz) !== entry.archive.sha256) errors.push('合併後 archive sha256 不符');
    return { ok: errors.length === 0, errors };
}

// 合併＋解壓＋核對（純邏輯）。回傳 { ok, errors[], data? }
function mergeEntry(entry, getPart) {
    const v = verifyEntry(entry, getPart);
    if (!v.ok) return { ok: false, errors: v.errors };
    const gz = Buffer.concat(entry.parts.map((p) => getPart(p.file)));
    let raw;
    try { raw = zlib.gunzipSync(gz); } catch (e) { return { ok: false, errors: ['gunzip 失敗：' + e.message] }; }
    if (raw.length !== entry.decompressed.size || sha256(raw) !== entry.decompressed.sha256) {
        return { ok: false, errors: ['解壓後大小或 sha256 不符'] };
    }
    return { ok: true, errors: [], data: raw };
}

function readManifest(file) {
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (m.format !== FORMAT || m.version !== VERSION) throw new Error('manifest 格式或版本不符（需要 ' + FORMAT + ' v' + VERSION + '）');
    if (!Array.isArray(m.items)) throw new Error('manifest 缺 items');
    return m;
}

function diskGetter(dir) {
    return (file) => {
        if (path.basename(file) !== file) return null; // 不允許路徑跳脫
        try { return fs.readFileSync(path.join(dir, file)); } catch (_) { return null; }
    };
}

// 寫檔：先寫 .partial 再改名，避免留下半個檔
function writeAtomic(file, buf) {
    const tmp = file + '.partial';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
}

function cmdPack(argv) {
    const VALUE_FLAGS = new Set(['--id', '--slice-mb', '--base-url']);
    const pos = [];
    for (let i = 0; i < argv.length; i++) {
        if (VALUE_FLAGS.has(argv[i])) i++;
        else if (!argv[i].startsWith('--')) pos.push(argv[i]);
    }
    const [input, outDir] = pos;
    const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
    const id = opt('--id');
    if (!input || !outDir || !id) throw new Error('pack 需要：<輸入檔> <輸出資料夾> --id <名稱>');
    const sliceBytes = Math.round(Number(opt('--slice-mb', '20')) * 1024 * 1024);
    const raw = fs.readFileSync(input);
    const { entry, partBufs } = buildEntry({ id, raw, sliceBytes });
    fs.mkdirSync(outDir, { recursive: true });
    for (const p of partBufs) writeAtomic(path.join(outDir, p.file), p.buf);
    const manifest = { format: FORMAT, version: VERSION, base_url: opt('--base-url', ''), items: [entry] };
    writeAtomic(path.join(outDir, id + '.manifest.json'), Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
    console.log('pack: ' + id + '，原始 ' + raw.length + ' 位元組，gzip ' + entry.archive.size + '，' + entry.parts.length + ' 片（每片至多 ' + sliceBytes + '）');
    return 0;
}

function pickItem(m, id) {
    const it = id ? m.items.find((x) => x.id === id) : m.items[0];
    if (!it) throw new Error('manifest 找不到項目 ' + id);
    return it;
}

function cmdVerify(argv) {
    const [mf, dir] = argv;
    if (!mf || !dir) throw new Error('verify 需要：<manifest.json> <片所在資料夾>');
    const m = readManifest(mf);
    let bad = 0;
    for (const it of m.items) {
        const v = verifyEntry(it, diskGetter(dir));
        console.log((v.ok ? 'OK   ' : 'FAIL ') + it.id + '（' + it.parts.length + ' 片）' + (v.ok ? '' : '：' + v.errors.join('；')));
        if (!v.ok) bad++;
    }
    return bad ? 1 : 0;
}

function cmdMerge(argv) {
    const [mf, dir, out] = argv;
    if (!mf || !dir || !out) throw new Error('merge 需要：<manifest.json> <片所在資料夾> <輸出檔>');
    const m = readManifest(mf);
    const it = pickItem(m, argv[3]);
    const r = mergeEntry(it, diskGetter(dir));
    if (!r.ok) { console.error('merge 失敗：' + r.errors.join('；')); return 1; }
    writeAtomic(out, r.data);
    console.log('merge OK：' + out + '（' + r.data.length + ' 位元組，sha256 ' + it.decompressed.sha256 + '）');
    return 0;
}

module.exports = { FORMAT, VERSION, DEFAULT_SLICE_BYTES, splitBuffer, partName, buildEntry, verifyEntry, mergeEntry, sha256 };

if (require.main === module) {
    const [cmd, ...rest] = process.argv.slice(2);
    const run = { pack: cmdPack, verify: cmdVerify, merge: cmdMerge }[cmd];
    if (!run) { console.error('用法：node scripts/clang-slice.js pack|verify|merge …（見檔頭）'); process.exitCode = 2; }
    else {
        try { process.exitCode = run(rest); }
        catch (e) { console.error('錯誤：' + (e && e.message ? e.message : e)); process.exitCode = 2; }
    }
}
