// 在「沒有 Node 全域」的 vm 沙箱裡執行打包後的 Worker 腳本，模擬網頁 Worker 環境，跑 hello.exe 並檢查輸出與結束碼。
//   node web/node_vm_test.js <wine_web_worker.js> <assets 目錄（含 wine/）> <exe> [預期輸出（latin1）] [預期結束碼]
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { loadWineAssets } = require('./assets_loader.js');
(async () => {
  const [, , workerJs, assetDir, exePath, wantOut, wantCode] = process.argv;
  const assets = await loadWineAssets((rel) => Promise.resolve(new Uint8Array(fs.readFileSync(path.join(assetDir, 'wine', rel)))));
  const exe = new Uint8Array(fs.readFileSync(exePath));
  const out = []; let end = null, resolveEnd; const ended = new Promise((r) => { resolveEnd = r; });
  const self_ = {
    postMessage: (m) => { if (m.type === 'stdout') out.push(Buffer.from(m.bytes)); else if (m.type === 'end') { end = m; resolveEnd(); } else if (m.type === 'file') console.log('FILE ' + m.path + ' = ' + JSON.stringify(Buffer.from(m.bytes).toString())); else if (m.type === 'stderr') process.stderr.write(Buffer.from(m.bytes)); },
  };
  // 刻意不給 require／process／Buffer／module／fs：任何殘留的 Node 相依都會在這裡 ReferenceError
  const ctx = vm.createContext({ self: self_, WebAssembly, TextEncoder, TextDecoder, console, performance, Intl, Date, Math, Uint8Array, Uint16Array, Uint32Array, Int32Array, Int16Array, Int8Array, Float64Array, Float32Array, BigInt, BigInt64Array, BigUint64Array, DataView, ArrayBuffer, SharedArrayBuffer, Map, Set, Object, Array, String, Number, JSON, Error, Promise, Symbol, setTimeout, clearTimeout, parseInt, parseFloat, isNaN, RegExp, Reflect, Proxy, WeakMap });
  vm.runInContext(fs.readFileSync(workerJs, 'utf8'), ctx);
  await self_.onmessage({ data: { type: 'run', assets, exe, exeName: path.basename(exePath), args: [], files: process.env.VMFILES ? Object.fromEntries(Object.entries(JSON.parse(process.env.VMFILES)).map(([k, v]) => [k, new Uint8Array(Buffer.from(v))])) : undefined, cwd: process.env.VMCWD, env: process.env.WENV ? JSON.parse(process.env.WENV) : {} } });
  await ended;
  const text = Buffer.concat(out).toString('latin1');
  console.log('stdout=' + JSON.stringify(text) + ' exit=' + end.exitCode + (end.error ? '\n' + end.error : ''));
  if (end.error) process.exit(1);
  if (wantOut !== undefined && text !== JSON.parse('"' + wantOut + '"')) { console.error('輸出不符'); process.exit(1); }
  if (wantCode !== undefined && end.exitCode !== Number(wantCode)) { console.error('結束碼不符'); process.exit(1); }
  console.log('OK');
})().catch((e) => { console.error(e); process.exit(1); });
