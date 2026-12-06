#!/usr/bin/env node
// 原生執行包「釘住的來源」核對（開發者用，發布前跑；只讀取，不安裝、不執行下載的檔案）。
// 用法：
//   node scripts/check-native-parts.js                 # 用 main-ext.js 的 NATIVE_GITHUB_BASE，經 raw.githubusercontent.com 讀取（附 ?cb= 避開快取）
//   node scripts/check-native-parts.js --base <網址>   # 核對別的釘住網址
//   node scripts/check-native-parts.js --git <commit>  # 離線：從本機 git 物件讀 parts/ 與 manifest.json（需在 repo 內）
// 核對項目（與安裝程式 readFromGithub 相同的條件，外加清單本身）：
//   1. 每個分割段：大小與 md5 等於 main-ext.js 內嵌清單（NATIVE_RUNTIME_MANIFEST）的 parts[].size／md5。
//   2. 每個檔案：分割段大小加總＝file.size，合併後 sha256＝file.sha256。
//   3. 來源的 manifest.json 與內嵌清單的 runtimeVersion、files 完全相同（避免「清單改了、釘住的 commit 還是舊的」）。
// 任何一項不符：列出來並以非零代碼結束。全部符合：印 "parts OK: N/N"。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const https = require('https');

const root = path.join(__dirname, '..');
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function readEmbedded() {
    const src = fs.readFileSync(path.join(root, 'main-ext.js'), 'utf8');
    const a = src.indexOf('const NATIVE_RUNTIME_MANIFEST = ');
    if (a < 0) throw new Error('main-ext.js 找不到 NATIVE_RUNTIME_MANIFEST');
    const em = /\r?\n\};\r?\n/.exec(src.slice(a));
    if (!em) throw new Error('main-ext.js 找不到 NATIVE_RUNTIME_MANIFEST 的結尾');
    const manifest = JSON.parse(src.slice(a + 'const NATIVE_RUNTIME_MANIFEST = '.length, a + em.index + 3));
    const base = /const NATIVE_GITHUB_BASE = "([^"]+)"/.exec(src);
    return { manifest, base: base ? base[1] : null };
}

function httpsGet(url) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { timeout: 30000, headers: { 'User-Agent': 'native-parts-check' } }, (res) => {
            if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ' ' + url)); }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', reject);
        });
        req.on('timeout', () => req.destroy(new Error('逾時 ' + url)));
        req.on('error', reject);
    });
}

function gitRoot() {
    return cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root }).toString().trim();
}

function makeReader(args) {
    const gi = args.indexOf('--git');
    if (gi >= 0) {
        const commit = args[gi + 1];
        if (!commit) throw new Error('--git 需要 commit');
        // 分支根目錄就是 git repo 根目錄（parts/、manifest.json 在那裡），與 raw 網址 <repo>/<commit>/parts/ 相同
        const top = gitRoot();
        const rel = (p) => p;
        return {
            label: 'git ' + commit,
            part: async (name) => cp.execFileSync('git', ['show', commit + ':' + rel('parts/' + name)], { cwd: top, maxBuffer: 1 << 26 }),
            text: async (p) => cp.execFileSync('git', ['show', commit + ':' + rel(p)], { cwd: top, maxBuffer: 1 << 26 }),
        };
    }
    const bi = args.indexOf('--base');
    const base = (bi >= 0 ? args[bi + 1] : readEmbedded().base || '').replace(/\/+$/, '');
    if (!base) throw new Error('找不到來源網址（main-ext.js 的 NATIVE_GITHUB_BASE 是空的）');
    const cb = () => '?cb=' + Date.now() + '-' + crypto.randomBytes(4).toString('hex');
    return {
        label: base,
        part: async (name) => httpsGet(base + '/parts/' + name + cb()),
        text: async (p) => httpsGet(base + '/' + p + cb()),
    };
}

async function main() {
    const args = process.argv.slice(2);
    const { manifest } = readEmbedded();
    const reader = makeReader(args);
    const problems = [];
    let partTotal = 0, partOk = 0, fileOk = 0;

    // 3. 來源的 manifest.json 與內嵌清單相同
    try {
        const remote = JSON.parse((await reader.text('manifest.json')).toString('utf8'));
        if (remote.runtimeVersion !== manifest.runtimeVersion) problems.push('manifest.json runtimeVersion 不符：來源 ' + remote.runtimeVersion + '，內嵌 ' + manifest.runtimeVersion);
        if (JSON.stringify(remote.files) !== JSON.stringify(manifest.files)) problems.push('manifest.json 的 files 與內嵌清單不同（來源的 commit 可能是舊版）');
    } catch (e) { problems.push('讀取 manifest.json 失敗：' + e.message); }

    for (const f of manifest.files) {
        let fileOkFlag = true;
        const bufs = [];
        let sum = 0;
        for (const p of f.parts || []) {
            partTotal++;
            let b;
            try { b = await reader.part(p.name); } catch (e) { problems.push('段 ' + p.name + ' 讀取失敗：' + e.message); fileOkFlag = false; continue; }
            if (b.length !== p.size) { problems.push('段 ' + p.name + ' 大小不符：來源 ' + b.length + '，清單 ' + p.size); fileOkFlag = false; continue; }
            if (md5(b) !== p.md5) { problems.push('段 ' + p.name + ' md5 不符：來源 ' + md5(b) + '，清單 ' + p.md5); fileOkFlag = false; continue; }
            partOk++;
            bufs.push(b);
            sum += b.length;
        }
        if (sum !== f.size) { problems.push(f.path + ' 分割段大小加總 ' + sum + ' ≠ 檔案大小 ' + f.size); fileOkFlag = false; }
        if (bufs.length === (f.parts || []).length && fileOkFlag) {
            const all = Buffer.concat(bufs);
            if (sha256(all) !== f.sha256) { problems.push(f.path + ' 合併後 sha256 不符：來源 ' + sha256(all) + '，清單 ' + f.sha256); fileOkFlag = false; }
        }
        if (fileOkFlag) fileOk++;
    }

    console.log('來源：' + reader.label);
    console.log('執行包版本：' + manifest.runtimeVersion + '（檔案 ' + manifest.files.length + ' 個）');
    console.log('parts OK: ' + partOk + '/' + partTotal + '　files OK: ' + fileOk + '/' + manifest.files.length);
    if (problems.length) {
        console.log('不符（' + problems.length + ' 項）：');
        for (const p of problems) console.log('  - ' + p);
        process.exitCode = 1;
    } else {
        console.log('全部符合：可以發布。');
    }
}

main().catch((e) => { console.error('核對失敗：' + (e && e.message ? e.message : e)); process.exitCode = 2; });
