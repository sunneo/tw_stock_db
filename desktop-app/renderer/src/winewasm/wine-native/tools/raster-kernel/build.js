// 編譯 raster_kernel.c → ../../raster_kernel.js（內嵌 base64）。編譯器同 build_freetype.js（yowasp-clang）。
'use strict';
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const REPO = path.resolve(__dirname, '../../../../../../..');
const BUNDLE = process.env.YOWASP_BUNDLE || path.join(REPO, 'ai-temp/clang-toolchain/yowasp-clang/x/package/gen/bundle.js');
(async () => {
  const { runClang, runLLVM } = await import(pathToFileURL(BUNDLE).href);
  let log = ''; const sink = (b) => { if (b) log += Buffer.from(b).toString(); };
  const run = async (f, a, files) => { try { return await f(a, files, { stderr: sink, stdout: sink }); } catch (e) { console.error(log); throw e; } };
  const o = await run(runClang, ['clang', '--target=wasm32', '-O3', '-ffreestanding', '-nostdlib', '-msimd128', '-mnontrapping-fptoint', '-c', '-o', 'k.o', 'k.c'], { 'k.c': fs.readFileSync(path.join(__dirname, 'raster_kernel.c')) });
  const l = await run(runLLVM, ['wasm-ld', '--no-entry', '--import-memory', '--strip-all', '--gc-sections', 'k.o', '-o', 'k.wasm'], { 'k.o': o['k.o'] });
  const w = Buffer.from(l['k.wasm']), m = new WebAssembly.Module(w), im = WebAssembly.Module.imports(m), ex = WebAssembly.Module.exports(m).map((e) => e.name);
  // 區段編號 11＝資料。用到堆疊時，物件檔會匯入 __stack_pointer（連結後的全域段不論有沒有用都在）
  const secs = []; for (let p = 8; p < w.length;) { const id = w[p++]; let n = 0, s = 0, b; do { b = w[p++]; n |= (b & 127) << s; s += 7; } while (b & 128); secs.push(id); p += n; }
  if (secs.includes(11) || Buffer.from(o['k.o']).includes('__stack_pointer') || im.length !== 1 || !ex.includes('tri')) throw new Error('核心不可含資料段或堆疊：區段 ' + secs + ' 匯入 ' + JSON.stringify(im) + ' 匯出 ' + ex);
  const b64 = w.toString('base64').replace(/.{1,120}/g, "  '$&' +\n").replace(/ \+\n$/, '');
  fs.writeFileSync(path.join(__dirname, '../../raster_kernel.js'), `'use strict';\n/* 由 tools/raster-kernel/build.js 產生，勿手改 */\nmodule.exports =\n${b64};\n`);
  console.log('raster_kernel.js', w.length, '位元組');
})().catch((e) => { console.error(e && e.message || e); process.exit(1); });
