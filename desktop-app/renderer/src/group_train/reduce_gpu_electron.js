'use strict';
// G3：GPU 梯度工作者的 Electron 主行程（隱藏視窗、暫存 userData、不載入桌面版 app）。
// 由 reduce_gpu_worker.js 啟動（環境變數：FA_GPU_PORT、FA_GPU_TOKEN、FA_GPU_PARENT、FA_GPU_UD）。
// 做的事：
//   1. 開一個 show:false 的視窗（file:// 頁面，WebGPU 可用）。
//   2. 用模組登錄表載入 cudaweb 訓練核心（renderer/src 底下的 studio-lib／gpu／js-gpgpu，依 require 掃描收集）。
//   3. 迴圈：GET /job 取得工作（參數＋序列），用 cudaweb 的 applyUpdate:false 路徑算平均梯度，POST /result 送回。
//   4. 父行程（節點）不見了就自己退出，不留下孤兒行程。
// 本檔只跑在 Electron 裡；不 require 任何 Node 程式進渲染程序（渲染程序只執行組好的字串）。
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.resolve(__dirname, '..');                 // renderer/src
const PORT = Number(process.env.FA_GPU_PORT);
const TOKEN = process.env.FA_GPU_TOKEN;
const PARENT = Number(process.env.FA_GPU_PARENT || 0);
const UD = process.env.FA_GPU_UD || os.tmpdir();
const ENTRY = ['studio-lib/training/full_param_step_device.js', 'gpu/nn_ops.js', 'studio-lib/core/hetero_cudaweb.js'];

// ── 模組登錄表：鍵＝相對 renderer/src 的路徑；js-gpgpu 包的非相對 require 對應到 node_modules/js-gpgpu
function specToKey(fromKey, spec) {
    if (spec.startsWith('js-gpgpu/')) return 'node_modules/' + spec;
    if (spec[0] !== '.') return null;
    const base = fromKey.split('/'); base.pop();
    for (const seg of spec.split('/')) { if (seg === '.' || seg === '') continue; if (seg === '..') base.pop(); else base.push(seg); }
    return base.join('/');
}
function scan() {
    const mods = {}, queue = ENTRY.slice();
    while (queue.length) {
        const key = queue.shift();
        if (key in mods) continue;
        const abs = path.join(SRC, key);
        if (!fs.existsSync(abs)) throw new Error('找不到模組：' + key);
        const src = fs.readFileSync(abs, 'utf8');
        mods[key] = src;
        const re = /require\((['"])([^'"]+)\1\)/g; let m;
        while ((m = re.exec(src))) {
            const k = specToKey(key, m[2]);
            if (k) queue.push(k.endsWith('.js') ? k : k + '.js');
        }
    }
    return mods;
}

function bootstrapSource() {
    const mods = scan();
    const block = Object.keys(mods).map((k) => JSON.stringify(k) + ': function (module, exports, require) {\n' + mods[k] + '\n}').join(',\n');
    return `(function () {
const __mods = {
${block}
};
const __cache = Object.create(null);
function __norm(base, spec) {
  const parts = base.split('/'); parts.pop();
  for (const seg of spec.split('/')) { if (seg === '.' || seg === '') continue; if (seg === '..') parts.pop(); else parts.push(seg); }
  return parts.join('/');
}
function __load(name) {
  if (__cache[name]) return __cache[name].exports;
  const fn = __mods[name]; if (!fn) throw new Error('未登錄的模組：' + name);
  const mod = { exports: {} }; __cache[name] = mod;
  fn.call(mod.exports, mod, mod.exports, (spec) => {
    if (spec.startsWith('js-gpgpu/')) return __load('node_modules/' + spec + (spec.endsWith('.js') ? '' : '.js'));
    if (spec[0] !== '.') throw new Error('不提供 Node 模組：' + spec);
    return __load(__norm(name, spec));
  });
  return mod.exports;
}
const BASE = 'http://127.0.0.1:${PORT}';
const TOK = ${JSON.stringify(TOKEN)};
const H = { 'x-token': TOK };
const FS = __load('studio-lib/training/full_param_step_device.js');
const NN = __load('gpu/nn_ops.js');
const CW = __load('studio-lib/core/hetero_cudaweb.js');
const resources = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function resourceFor(cfg) {
  const key = JSON.stringify(cfg);
  if (!resources.has(key)) {
    const g = await NN.getDevice(navigator);
    if (!g || !g.dev) throw new Error('沒有 WebGPU 裝置：' + (g && g.reason ? g.reason : '未知'));
    const state = FS.makeResidentState(g.dev, cfg, null);   // 參數每次呼叫都由 upload:'direct' 寫入，初值不影響結果
    resources.set(key, CW.createCudawebResource({ id: 'gpu', nn: NN, device: g.dev, state: state, clip: 1.0,
      fullParamStepDevice: FS.fullParamStepDevice, loadResident: FS.loadResident }));
  }
  return resources.get(key);
}
// 封包：u32 headerLen | header JSON | 二進位（f32）
function pack(obj, f32) {
  const hb = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(4 + hb.length + (f32 ? f32.byteLength : 0));
  new DataView(out.buffer).setUint32(0, hb.length, true);
  out.set(hb, 4);
  if (f32) out.set(new Uint8Array(f32.buffer), 4 + hb.length);
  return out;
}
async function post(path, body, type) {
  return fetch(BASE + path, { method: 'POST', headers: Object.assign({ 'content-type': type || 'application/octet-stream' }, H), body: body });
}
async function loop() {
  for (;;) {
    let r;
    try { r = await fetch(BASE + '/job', { headers: H }); } catch (e) { await sleep(200); continue; }
    if (r.status === 410) return 'closed';
    if (r.status !== 200) { await sleep(50); continue; }
    const buf = new Uint8Array(await r.arrayBuffer());
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const hl = dv.getUint32(0, true);
    const hdr = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + hl)));
    const off = 4 + hl;
    const f = new Float32Array(buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + buf.byteLength));
    try {
      const res = await resourceFor(hdr.cfg);
      const params = {}; let k = 0;
      for (const [name, len] of hdr.names) { params[name] = Float64Array.from(f.subarray(k, k + len)); k += len; }
      const out = await res.impl.gradient({ params, seqs: hdr.seqs });
      const total = hdr.names.reduce((s, [, n]) => s + n, 0);
      const g = new Float32Array(total); k = 0;
      for (const [name, len] of hdr.names) { g.set(out.grads[name], k); k += len; }
      await post('/result', pack({ ok: true, loss: out.loss, n: out.n, ms: out.ms, computeMs: out.computeMs }, g));
    } catch (e) {
      await post('/result', pack({ ok: false, error: String(e && e.message ? e.message : e) }, null));
    }
  }
}
// 啟動：不 await 迴圈（executeJavaScript 會等回傳值）
window.__faGpuWorker = { loop: loop };
loop().catch((e) => { post('/fatal', JSON.stringify({ error: String(e && e.message ? e.message : e) }), 'application/json').catch(() => {}); });
return 'started';
})()`;
}

app.commandLine.appendSwitch('no-sandbox');
app.whenReady().then(async () => {
    if (!PORT || !TOKEN) { console.error('缺少 FA_GPU_PORT／FA_GPU_TOKEN'); app.exit(2); return; }
    if (PARENT) {
        // 父行程不見了就退出（不留孤兒）
        setInterval(() => { try { process.kill(PARENT, 0); } catch (e) { app.exit(0); } }, 1000).unref();
    }
    fs.mkdirSync(UD, { recursive: true });
    const page = path.join(UD, 'gpu_worker_page.html');
    fs.writeFileSync(page, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    const w = new BrowserWindow({ show: false, width: 320, height: 240, webPreferences: { contextIsolation: false, backgroundThrottling: false } });
    await w.loadFile(page);
    const src = bootstrapSource();
    const r = await w.webContents.executeJavaScript(src);
    console.log('GPU_WORKER ' + r);
});
