#!/usr/bin/env node
// C++ → LLVM IR（.ll）或 wasm 可執行檔，用 @yowasp/clang（clang++ 編成 wasm 的工具鏈）。
// 用法：node cxx.mjs --ll|--wasm [--O2] -o 輸出 來源.cpp [更多來源.cpp…]
//   --ll    輸出 LLVM IR 文字（.ll），clang++ -S -emit-llvm
//   --wasm  輸出 wasm 可執行檔（wasm32-wasip1），可交給 tools/run-wasm.mjs 或 app 的 lli／wasmrun
// 工具鏈位置：環境變數 CLANG_BUNDLE（指向 @yowasp/clang 的 gen/bundle.js），沒設就用 tools/node_modules。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
function bundlePath() {
  const cands = [process.env.CLANG_BUNDLE, path.join(here, 'node_modules/@yowasp/clang/gen/bundle.js')].filter(Boolean);
  const hit = cands.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('找不到 @yowasp/clang（設 CLANG_BUNDLE=…/gen/bundle.js，或在 tools/ 執行 npm i @yowasp/clang）');
  return path.resolve(hit);
}

function parse(argv) {
    const o = { mode: null, out: null, srcs: [], opt: '-O2', inc: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--ll') o.mode = 'll';
        else if (a === '--wasm') o.mode = 'wasm';
        else if (a === '-o') o.out = argv[++i];
        else if (a === '-I') o.inc.push(argv[++i]);
        else if (/^-O[0-3s]$/.test(a)) o.opt = a;
        else o.srcs.push(a);
    }
    if (!o.mode || !o.out || !o.srcs.length) throw new Error('用法：cxx.mjs --ll|--wasm [-O2] -o 輸出 來源.cpp…');
    return o;
}

async function main() {
    const o = parse(process.argv.slice(2));
    const { runClang } = await import(pathToFileURL(bundlePath()).href);
    // 來源放進虛擬檔案系統（相對名稱），輸出名稱固定，取回後寫到使用者指定的路徑
    const files = {};
    // -I 目錄：把裡面的 .h 放進虛擬檔案系統（同名），並加 -I.
    for (const dir of o.inc) for (const h of fs.readdirSync(dir)) if (h.endsWith('.h')) files[h] = fs.readFileSync(path.join(dir, h), 'utf8');
    const names = o.srcs.map((p, i) => {
        const base = path.basename(p);
        const key = (files[base] !== undefined ? i + '_' : '') + base;
        files[key] = fs.readFileSync(p, 'utf8').replace(/\"[.][.]\/common\//g, '"');   // 標頭都攤平在虛擬根目錄
        return key;
    });
    const outName = o.mode === 'll' ? 'out.ll' : 'out.wasm';
    const args = ['clang++', '--target=wasm32-wasip1', o.opt, '-std=c++17', '-fno-exceptions', '-fno-rtti'];
    if (o.inc.length) args.push('-I.');
    if (o.mode === 'll') args.push('-S', '-emit-llvm');
    if (o.mode === 'wasm') args.push('-Wl,--allow-undefined', '-Wl,--export-table'); // 函式表匯出：回呼（GTK／GLib）經它呼叫 // SDL/GL/CL 等主機函式留成 env 匯入
    args.push(...names, '-o', outName);
    const res = await runClang(args, files);
    const bytes = res[outName];
    if (!bytes) throw new Error('clang++ 沒有產生 ' + outName);
    fs.mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true });
    fs.writeFileSync(o.out, bytes);
    console.log('cxx: ' + o.out + '（' + bytes.length + ' 位元組，' + o.mode + '，' + o.opt + '）');
}

main().catch((e) => { console.error('cxx 失敗：' + (e && e.message ? e.message : e)); process.exitCode = 1; });
