#!/usr/bin/env node
// 在 Node 內跑 cxx.mjs 產生的 wasm（與 app 的 llvm_host／runHost 同一條路徑）。
// 用法：node run-node.cjs <程式.wasm> [--ll <程式.ll>] [--frames N] [參數…]
//   --ll：若 .ll 第一行有 "; fa-opencl: icd"，就照 app 的做法改接 ICD 載入器（CLC／SPIR-V 驅動，CPU 路線）。
// 注意：GUI 類程式（SDL／GTK／GL）在這裡用的是「無頭」的 gui 橋（不開視窗、不接事件），只用來確認程式能跑完、沒有 trap；
// 真實的視窗與互動要在 app 的 run terminal 裡跑（那邊才有 _pyBridgeGui）。
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = path.resolve(__dirname, '..', '..', '..');          // renderer/src
const L = require(path.join(SRC, 'uml', 'llvm_core.js'));
const H = require(path.join(SRC, 'uml', 'llvm_host.js'));
const X = require(path.join(SRC, 'uml', 'llvm_cl_icd.js'));
const ICD = require(path.join(SRC, 'gpgpu', 'opencl', 'cl_icd.js'));
const CLC = require(path.join(SRC, 'gpgpu', 'opencl', 'clc_js.js'));
const SPV = require(path.join(SRC, 'gpgpu', 'opencl', 'spv_js.js'));
const OPS = require(path.join(SRC, 'gpgpu', 'opencl', 'cl_host_ops.js'));
const CACHE = require(path.join(SRC, 'gpgpu', 'opencl', 'cl_cache.js'));

async function main() {
    const argv = process.argv.slice(2);
    const wasmPath = argv.shift();
    let llPath = null; const rest = [];
    for (let i = 0; i < argv.length; i++) { if (argv[i] === '--ll') llPath = argv[++i]; else rest.push(argv[i]); }
    if (!wasmPath) { console.error('用法：run-node.cjs <程式.wasm> [--ll 程式.ll] [參數…]'); return 2; }
    const ir = llPath ? fs.readFileSync(llPath, 'utf8') : '';
    const icd = X.wantsIcd(ir);
    const warns = [];
    // 無頭 gui 橋：音訊的佇列長度回 0 秒（讓程式持續送樣本），其餘視窗操作回 null（不開視窗）
    const gui = async (op, args) => (op === "audio" ? (args && args.cmd === "stream_queued" ? { seconds: 0 } : { ok: true }) : null);
    // 檔案系統（fopen 等）：無頭執行時直接讀寫磁碟（app 裡是終端機沙盒）
    const dfs = { read: (p) => (fs.existsSync(p) ? fs.readFileSync(p) : null), write: (p, b) => fs.writeFileSync(p, b), exists: (p) => fs.existsSync(p), remove: (p) => fs.rmSync(p, { force: true }) };
    const o = { gui, fs: dfs, warn: (t) => warns.push(String(t)) };
    if (icd) {
        const loader = ICD.createLoader({ cache: CACHE.createCache({}) });
        loader.registerDriver(ICD.makeClcDriver({ mods: { FaClc: CLC, FaSpv: SPV } }));
        o.clIcd = { mod: X, ops: OPS.create(loader) };
    }
    const host = H.create(o);
    host.install(L);
    const bytes = fs.readFileSync(wasmPath);
    const io = { args: ['prog'].concat(rest) };
    io.fs = dfs;   // WASI 檔案（fd 3 預開目錄、fopen 讀寫）也走同一個檔案系統
    const r = await L.runHost(bytes, io, host.impls, undefined, null);
    process.stdout.write(Buffer.from(r.stdoutBytes || []).toString('utf8'));
    if (r.stderrBytes && r.stderrBytes.length) process.stderr.write(Buffer.from(r.stderrBytes).toString('utf8'));
    for (const w of warns) process.stderr.write('[warn] ' + w + '\n');
    console.error('exit=' + r.exitCode + (r.trap ? ' trap=' + r.trap : '') + (icd ? ' (icd)' : ''));
    return r.trap ? 1 : (r.exitCode || 0);
}
main().then((c) => { process.exitCode = c; }, (e) => { console.error('run-node 失敗：' + (e && e.stack || e)); process.exitCode = 2; });
