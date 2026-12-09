#!/usr/bin/env node
// 測試：clang 切片下載（floating-assistant.js 的 _clangFetchSlices／_clangMergeItem）與打包（scripts/clang-pack.js）。
// 不連網：用假的 fetch（從本機資料夾供應檔案）與假的 Cache Storage（Map）。
// 方法直接從 renderer/src/floating-assistant.js 抽出來執行（與 HARNESS 的做法相同，先把 CRLF 換成 LF）。
// 用法：node scripts/clang-fetch.test.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { buildEntry, sha256 } = require('./clang-slice.js');
const { tarHeader, buildOverlayTar } = require('./clang-pack.js');

const ROOT = path.resolve(__dirname, '..');
const FA = path.join(ROOT, 'renderer', 'src', 'floating-assistant.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
    if (cond) { pass++; console.log('ok   ' + name); }
    else { fail++; console.log('FAIL ' + name + (extra ? '：' + extra : '')); }
}
async function expectReject(name, p, re) {
    try { await p; check(name, false, '沒有丟錯'); }
    catch (e) { check(name, re ? re.test(e.message) : true, '錯誤訊息：' + e.message); return e; }
}

// ---- 從 floating-assistant.js 抽出 class 的方法（不靠執行整個檔案）----
function extractMethods(names) {
    const src = fs.readFileSync(FA, 'utf8').split('\r\n').join('\n');
    const out = [];
    for (const name of names) {
        const re = new RegExp('\\n    (async )?' + name + '\\(');
        const m = re.exec(src);
        if (!m) throw new Error('找不到方法 ' + name);
        const start = m.index + 1;
        const lineEnd = src.indexOf('\n', start);
        const line = src.slice(start, lineEnd);
        if (/\{ return .*\}$/.test(line)) { out.push(line); continue; }   // 單行方法
        const end = src.indexOf('\n    }\n', start);
        if (end < 0) throw new Error('方法 ' + name + ' 結尾找不到');
        out.push(src.slice(start, end + '\n    }'.length));
    }
    return out;
}
const METHODS = ['_clangBase', '_clangMime', '_clangSha256Hex', '_clangGunzip', '_clangGet', '_clangProgress', '_clangFetchUpstream', '_clangFallbackBase', '_clangMergeItem', '_clangFetchSlices'];
const Klass = new Function('"use strict"; return class T {\n' + extractMethods(METHODS).join('\n') + '\n};')();

// ---- 假的 Cache Storage 與 fetch ----
class FakeCache {
    constructor() { this.m = new Map(); }
    async match(url) { const v = this.m.get(url); return v ? new Response(v.slice(0), { status: 200 }) : undefined; }
    async put(url, resp) { this.m.set(url, new Uint8Array(await resp.arrayBuffer())); }
    async delete(url) { return this.m.delete(url); }
}
function serve(map, log) {
    return async (url) => {
        log.push(url);
        const u = String(url);
        if (!(u in map)) return new Response('not found', { status: 404 });
        const v = map[u];
        if (typeof v === 'function') return v();
        return new Response(v, { status: 200 });
    };
}

function randBuf(n, seed) {
    // 可重現的隨機資料（不可壓縮的部分）＋一段可壓縮的部分
    const out = Buffer.alloc(n);
    let h = crypto.createHash('sha256').update(String(seed)).digest();
    for (let i = 0; i < n; i += 32) { h.copy(out, i, 0, Math.min(32, n - i)); h = crypto.createHash('sha256').update(h).digest(); }
    return out;
}

async function main() {
    const T = new Klass();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clang-fetch-test-'));

    // ---------- 1. 項目層級：切片→合併→位元相同 ----------
    {
        const raw = Buffer.concat([randBuf(3 * 1024 * 1024 + 123, 'a'), Buffer.alloc(200000, 0x41)]);
        const { entry, partBufs } = buildEntry({ id: 'unit.bin', raw, sliceBytes: 1024 * 1024 });
        const byName = new Map(partBufs.map((p) => [p.file, new Uint8Array(p.buf)]));
        const got = await T._clangMergeItem(entry, async (f) => byName.get(f) || null);
        check('1a 合併解壓後位元相同（' + raw.length + ' 位元組，' + entry.parts.length + ' 片）', Buffer.from(got).equals(raw));
        // 壞片：改一個位元組
        const bad = new Map(byName); const b1 = Buffer.from(bad.get(entry.parts[1].file)); b1[7] ^= 0xff; bad.set(entry.parts[1].file, new Uint8Array(b1));
        const e1 = await expectReject('1b 壞片被擋（sha256 不符，訊息含片名）', T._clangMergeItem(entry, async (f) => bad.get(f) || null), new RegExp(entry.parts[1].file.replace(/\./g, '\\.') + ' sha256 不符'));
        void e1;
        // 缺片
        const missing = new Map(byName); missing.delete(entry.parts[2].file);
        await expectReject('1c 缺片被擋', T._clangMergeItem(entry, async (f) => missing.get(f) || null), /缺片/);
        // 截斷的片（大小不符）
        const trunc = new Map(byName); trunc.set(entry.parts[0].file, new Uint8Array(byName.get(entry.parts[0].file).slice(0, 1000)));
        await expectReject('1d 截斷片被擋（大小不符）', T._clangMergeItem(entry, async (f) => trunc.get(f) || null), /大小不符/);
        // 清單的解壓後 sha256 被竄改
        const tam = JSON.parse(JSON.stringify(entry)); tam.decompressed.sha256 = sha256(Buffer.from('x'));
        await expectReject('1e 解壓後 sha256 不符被擋', T._clangMergeItem(tam, async (f) => byName.get(f) || null), /解壓後/);
    }

    // ---------- 2. 真的打包（CLI）→ 真的下載流程（假 fetch、假快取）----------
    const srcDir = path.join(tmp, 'src'); fs.mkdirSync(srcDir);
    const pkgDir = path.join(tmp, 'pkg'); fs.mkdirSync(pkgDir);
    const files = { 'bundle.js': randBuf(70000, 'b'), 'llvm.core.wasm': randBuf(2.5 * 1024 * 1024, 'c'), 'llvm.core2.wasm': randBuf(2000, 'd'), 'llvm.core3.wasm': randBuf(5000, 'e'), 'llvm.core4.wasm': randBuf(787, 'f'), 'llvm-resources.tar': randBuf(1.5 * 1024 * 1024, 'g') };
    for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(srcDir, n), b);
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@yowasp/clang', version: '9.9.9-test' }));
    fs.writeFileSync(path.join(pkgDir, 'README.md'), '# test\n');
    const outDir = path.join(tmp, 'out');
    const cli = spawnSync(process.execPath, [path.join(__dirname, 'clang-pack.js'), '--src', srcDir, '--pkg', pkgDir, '--out', outDir, '--slice-mb', '0.5', '--base-url', 'https://example.test/vendor/clang/9.9.9-test'], { encoding: 'utf8' });
    check('2a clang-pack CLI 成功（退出碼 0）', cli.status === 0, cli.stderr || cli.stdout);
    const vdir = path.join(outDir, 'vendor', 'clang', '9.9.9-test');
    const manifest = JSON.parse(fs.readFileSync(path.join(vdir, 'manifest.json'), 'utf8'));
    check('2b 清單：format／version／項目數（6 檔＋overlay＝7）', manifest.format === 'fa-toolchain-slices' && manifest.version === 1 && manifest.items.length === 7, JSON.stringify(manifest.items.map((i) => i.id)));
    const sizes = manifest.items.map((i) => i.parts.every((p) => p.size <= 0.5 * 1024 * 1024));
    check('2c 每片 ≤ 切片上限', sizes.every(Boolean));

    // 第二次打包 → 位元組相同（可重現）
    const outDir2 = path.join(tmp, 'out2');
    spawnSync(process.execPath, [path.join(__dirname, 'clang-pack.js'), '--src', srcDir, '--pkg', pkgDir, '--out', outDir2, '--slice-mb', '0.5', '--base-url', 'https://example.test/vendor/clang/9.9.9-test'], { encoding: 'utf8' });
    const v2 = path.join(outDir2, 'vendor', 'clang', '9.9.9-test');
    const same = fs.readdirSync(vdir).every((f) => fs.readFileSync(path.join(vdir, f)).equals(fs.readFileSync(path.join(v2, f))));
    check('2d 重打包位元組相同（可重現）', same && fs.readdirSync(vdir).length === fs.readdirSync(v2).length);

    // 假的伺服器：base 下的檔案＝vdir 內容（測試時把 _clangBase 換成假的網址；正式值在 floating-assistant.js）
    const base = manifest.base_url + '/';
    Klass.prototype._clangBase = function () { return base; };
    const served = {};
    for (const f of fs.readdirSync(vdir)) served[base + f] = fs.readFileSync(path.join(vdir, f));
    const expected = {};
    for (const [n, b] of Object.entries(files)) expected[n] = b;
    expected['fa-overlay.tar'] = buildOverlayTar(path.join(ROOT, 'scripts', 'clang-overlay'), pkgDir);

    // 完整下載（所有片都正常）
    {
        const cache = new FakeCache(); const log = [];
        const realFetch = global.fetch;
        global.fetch = serve(served, log);
        try {
            const statuses = [];
            const ok = await T._clangFetchSlices.call(T, cache, (s) => statuses.push(s));
            check('2e 完整下載成功（回傳清單）', !!ok && Array.isArray(ok.items));
            let allSame = true;
            for (const [n, b] of Object.entries(expected)) {
                const got = cache.m.get(base + n);
                if (!got || !Buffer.from(got).equals(Buffer.from(b))) { allSame = false; console.log('     不同：' + n); }
            }
            check('2f 快取內每個檔解壓後位元相同（含 fa-overlay.tar）', allSame);
            const leftovers = [...cache.m.keys()].filter((k) => k.includes('parts/'));
            check('2g 完成後片暫存已清掉', leftovers.length === 0, leftovers.length + ' 個');
        } finally { global.fetch = realFetch; }
    }

    // 中斷後續傳：已存的片不重下（先放前半項目的片到 parts/，其餘用網路）
    {
        const cache = new FakeCache(); const log = [];
        const first = manifest.items[1];                  // llvm.core.wasm（多片）
        for (let i = 0; i < Math.ceil(first.parts.length / 2); i++) {
            const p = first.parts[i];
            await cache.put(base + 'parts/' + p.file, new Response(served[base + p.file]));
        }
        const realFetch = global.fetch;
        global.fetch = serve(served, log);
        try {
            const ok = await T._clangFetchSlices.call(T, cache, null);
            const refetched = log.filter((u) => first.parts.some((p) => u === base + p.file)).length;
            const expectedFetch = first.parts.length - Math.ceil(first.parts.length / 2);
            check('2h 續傳：已完成的片不重下（只抓 ' + expectedFetch + ' 片）', !!ok && refetched === expectedFetch, '實際抓 ' + refetched);
            check('2i 續傳結果位元相同', Buffer.from(cache.m.get(base + first.id)).equals(Buffer.from(expected[first.id])));
        } finally { global.fetch = realFetch; }
    }

    // 壞片被擋：伺服器上某片被改壞 → 丟錯、不存成品、暫存的壞片不會被留下
    {
        const cache = new FakeCache(); const log = [];
        const bad = Object.assign({}, served);
        const target = manifest.items[1].parts[1].file;
        const b = Buffer.from(bad[base + target]); b[0] ^= 1; bad[base + target] = b;
        const realFetch = global.fetch;
        global.fetch = serve(bad, log);
        try {
            const err = await expectReject('2j 伺服器上的壞片被擋（丟錯，訊息含片名）', T._clangFetchSlices.call(T, cache, null), new RegExp(target.replace(/\./g, '\\.') + ' 下載後大小或 sha256 不符'));
            void err;
            check('2k 壞片不存成品（llvm.core.wasm 不在快取）', !cache.m.has(base + manifest.items[1].id));
            check('2l 壞片不存進暫存', !cache.m.has(base + 'parts/' + target));
        } finally { global.fetch = realFetch; }
    }

    // 404（尚未上傳 manifest）→ 回傳 false，讓呼叫端退回 unpkg
    {
        const cache = new FakeCache();
        const realFetch = global.fetch;
        global.fetch = serve({}, []);
        try {
            const ok = await T._clangFetchSlices.call(T, cache, null);
            check('2m 沒有 manifest（404）回傳 false', ok === false);
        } finally { global.fetch = realFetch; }
    }

    // 清單格式不符
    {
        const cache = new FakeCache();
        const realFetch = global.fetch;
        global.fetch = serve({ [base + 'manifest.json']: JSON.stringify({ format: 'x', version: 1, items: [] }) }, []);
        try { await expectReject('2n 清單格式不符丟錯', T._clangFetchSlices.call(T, cache, null), /格式或版本不符/); }
        finally { global.fetch = realFetch; }
    }

    // ---------- 3. 覆蓋檔 tar 的表頭（ustar 基本格式）----------
    {
        const h = tarHeader('include/fa/x.h', 12);
        const ck = parseInt(h.toString('latin1', 148, 154), 8);
        let sum = 0; for (let i = 0; i < 512; i++) sum += (i >= 148 && i < 156) ? 0x20 : h[i];
        check('3a ustar 校驗和正確', ck === sum);
        check('3b ustar magic', h.toString('latin1', 257, 262) === 'ustar');
        const tarBuf = buildOverlayTar(path.join(ROOT, 'scripts', 'clang-overlay'), pkgDir);
        const names = []; let off = 0;
        while (off + 512 <= tarBuf.length) {
            const name = tarBuf.toString('latin1', off, off + 100).replace(/\0.*$/s, '');
            if (!name) break;
            const size = parseInt(tarBuf.toString('latin1', off + 124, off + 135).trim(), 8);
            names.push(name);
            off += 512 + Math.ceil(size / 512) * 512;
        }
        check('3c 覆蓋檔 tar 內含 NOTICE 與套件來源檔', names.includes('share/doc/fa-clang/NOTICE.txt') && names.includes('share/doc/fa-clang/yowasp-clang/package.json'), names.join(', '));
    }

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('\n通過 ' + pass + '、失敗 ' + fail);
    process.exitCode = fail ? 1 : 0;
}

main().catch((e) => { console.error('測試程式錯誤：', e); process.exitCode = 2; });
