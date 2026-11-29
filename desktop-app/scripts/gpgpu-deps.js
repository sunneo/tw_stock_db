#!/usr/bin/env node
'use strict';
/*
 * gpgpu-deps.js — 只讀的依賴分析：掃描 renderer/src/gpu 每個模組的依賴，列出三種邊與分層違規。
 *   1. require：require('./x.js')（只看 './' 本地相對路徑）
 *   2. UMD 全域：模組掛 self.FaXxx（提供方）、其他檔案讀取 .FaXxx（使用方）
 *   3. 依賴注入：呼叫端 `const V = require('./x.js')` 之後以 `key: V` 傳進去（呼叫端 → x）；
 *      被注入方以 o.key / opts.key 讀取（只記錄，不畫成依賴邊，因為真正的依賴在呼叫端）。
 * 分層（rank 越小越下層）：base 0；ops、frontend-opencl、frontend-cudaweb 為 1；client 為 2。
 * 違規 = 下層（rank 小）依賴上層（rank 大）。test / tool 不參與違規判定，只列邊。
 * 只讀檔案，不寫任何東西。用法：node scripts/gpgpu-deps.js [--json]
 * 限制：逐行以 // 與 * 開頭略過註解；字串內的 require 文字仍會被計入（未逐字解析）。
 */
const fs = require('fs');
const path = require('path');

const RANK = { base: 0, ops: 1, 'frontend-opencl': 1, 'frontend-cudaweb': 1, client: 2 };

// 分類規則（依檔名，先命中者為準）。沒命中的歸 unclassified，要人工補。
const RULES = [
  [/_test\.(js|py)$|\.test\.js$/, 'test'],
  [/^(bench_|cpu_gemm_bench|cpu_gemm_multi_bench|cpu_gemm_race_run|async_overlap_fake_bench|bench_run|node_eval)/, 'tool'],
  [/^(mp_core|onnx_lite)\.js$/, 'base'], // onnx_lite：通用 ONNX 讀寫器，無模型專屬邏輯（W-4 分層決定，見 DESIGN.gpgpu.move-plan.md §13）
  [/^(cl_|clc_|spv_)/, 'frontend-opencl'],
  [/^(cudaweb_|cudnn_subset)/, 'frontend-cudaweb'],
  [/^(gpu_core|gpu_fakes|kernel_gen|kernel_templates|kernel_select|kernel_race|gpu_pool|gpu_mem|gpu_async_queue|gpu_preload|gpu_limits|device_pick|variant_race|variant_table|mm_geom|kir|kir_|profile_priors|nr_gen_params|gpu_race_device)/, 'base'],
  [/^(nn_ops|mm_|conv_|attn_|fused_ops|infer_ops|infer_poc_core|matmulnbits_|cpu_gemm|cpu_share|hetero_|q8mm_splitk|o1m_|layer_batch|head_service|graph_session|onnx_interp|onnx_ops_more)/, 'ops'],
  [/^(qwen_|whisper_|moss_|midi_|llm_|llava_|vit_|smolvlm_|onnx_|train_|full_param_|studio|lora)/, 'client'],
];

function classify(file) {
  for (const [re, layer] of RULES) if (re.test(file)) return layer;
  return 'unclassified';
}

function rankOf(layer) {
  return Object.prototype.hasOwnProperty.call(RANK, layer) ? RANK[layer] : null;
}

function stripComments(src) {
  return src.split(/\r?\n/).filter((ln) => {
    const t = ln.trim();
    return !(t.startsWith('//') || t.startsWith('*') || t.startsWith('/*'));
  }).join('\n');
}

function toModule(p) {
  const base = p.replace(/^\.\//, '');
  return /\.(js|py)$/.test(base) ? base : base + '.js';
}

// 遞迴索引 .js 檔（W-8 之後模組在子目錄 core／ops／opencl／cudaweb／platform／tools）：以檔名為鍵，檔名在套件內唯一。
const JS_SKIP = new Set(['.git', 'node_modules', 'examples', 'extensions', 'tests']);
const jsIndexCache = {};
function jsIndex(dir) {
  if (jsIndexCache[dir]) return jsIndexCache[dir];
  const idx = {};
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) { if (!JS_SKIP.has(f) && !f.startsWith('.')) walk(p); continue; }
      if (/\.js$/.test(f) && !(f in idx)) idx[f] = p;
    }
  })(dir);
  jsIndexCache[dir] = idx;
  return idx;
}
const fileOf = (dir, f) => jsIndex(dir)[f];

// 已知例外（分層違規不計入 violations，改列在 exceptions）。
// gpu_fakes.js：測試用假裝置，留在 FloatingAssistant 當測試輔助，不進套件（W-5 決定，管理者 2026-11-29）。
const EXCEPTIONS = { 'gpu_fakes.js': '測試輔助假裝置，留在 FloatingAssistant，不進套件（W-5 決定）' };

function analyze(dir) {
  const files = Object.keys(jsIndex(dir)).sort();
  const src = {};
  for (const f of files) src[f] = stripComments(fs.readFileSync(fileOf(dir, f), 'utf8'));

  // UMD 提供方：name -> file（模組自己掛的）
  const provides = {};
  for (const f of files) {
    const re = /\b(?:root|self|globalThis|g|win)\.(Fa[A-Z]\w*)\s*=[^=]/g;
    let m;
    while ((m = re.exec(src[f]))) provides[m[1]] = provides[m[1]] || f;
  }
  // 嵌入腳本替模組掛的全域（scripts/embed-code-ui.js 的 self.FaXxx = module.exports）。只記錄，不當作 gpu 內的提供方。
  const embedProvided = {};
  const embedPath = path.join(dir, '..', '..', '..', 'scripts', 'embed-code-ui.js');
  if (fs.existsSync(embedPath)) {
    const es = fs.readFileSync(embedPath, 'utf8');
    const re = /self\.(Fa[A-Z]\w*)\s*=\s*module\.exports/g;
    let m;
    while ((m = re.exec(es))) embedProvided[m[1]] = true;
  }

  const edges = []; // {from,to,type,detail}
  const unresolvedUmd = [];
  const injectKeysRead = {}; // key -> count（被注入方讀取）
  const injectWired = []; // {caller,key,target}（先收全部，最後只留被讀取的 key 且呼叫端不是測試／工具）
  const injectCandidates = [];
  const missingRequire = [];
  const externalEdges = []; // gpu → gpu 以外（../）的 require，不做分層判定

  for (const f of files) {
    const text = src[f];
    // 1. require
    const reReq = /require\(\s*['"`](\.\.?\/[^'"`]+)['"`]\s*\)/g;
    let m;
    const seen = new Set();
    while ((m = reReq.exec(text))) {
      if (m[1].startsWith('../') && !files.includes(toModule(m[1]))) {
        // 跨資料夾（例如 ../studio/…）：只記錄，不納入分層判定
        const ext = path.posix.normalize('renderer/src/gpu/' + m[1]);
        const k = 'ext>' + ext;
        if (!seen.has(k)) { seen.add(k); externalEdges.push({ from: f, to: ext }); }
        continue;
      }
      const to = toModule(m[1]);
      if (!files.includes(to)) { missingRequire.push({ from: f, to }); continue; }
      if (to === f) continue;
      const k = 'require>' + to;
      if (!seen.has(k)) { seen.add(k); edges.push({ from: f, to, type: 'require' }); }
    }
    // 2. UMD 使用方
    const provideHere = new Set();
    const reProv = /\b(?:root|self|globalThis|g|win)\.(Fa[A-Z]\w*)\s*=[^=]/g;
    while ((m = reProv.exec(text))) provideHere.add(m[1]);
    const reUse = /\b(?:root|self|globalThis|g|win)\.(Fa[A-Z]\w*)\b/g;
    const useSeen = new Set();
    while ((m = reUse.exec(text))) {
      const name = m[1];
      if (provideHere.has(name) || useSeen.has(name)) continue;
      useSeen.add(name);
      if (provides[name] && provides[name] !== f) edges.push({ from: f, to: provides[name], type: 'umd', detail: name });
      else if (!provides[name]) unresolvedUmd.push({ file: f, name, byEmbed: !!embedProvided[name] });
    }
    // 3. 注入：變數綁定 require，再以 key: 變數 傳入
    const varMod = {};
    const reBind = /(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"`](\.\/[^'"`]+)['"`]\s*\)/g;
    while ((m = reBind.exec(text))) varMod[m[1]] = toModule(m[2]);
    const reKey = /\b([A-Za-z_]\w*)\s*:\s*(\w+)\b/g;
    while ((m = reKey.exec(text))) {
      if (Object.prototype.hasOwnProperty.call(varMod, m[2]) && varMod[m[2]] !== f) {
        injectCandidates.push({ caller: f, key: m[1], target: varMod[m[2]] });
      }
    }
    // 被注入方讀取 o.key.fn( / opts.key.fn(
    const reOpt = /\b(?:o|opts|opt|deps|options)\.(\w+)\.\w+\s*\(/g;
    while ((m = reOpt.exec(text))) injectKeysRead[m[1]] = (injectKeysRead[m[1]] || 0) + 1;
  }
  // 只保留：key 在被注入方讀取清單中，且呼叫端是有分層的檔案（測試與工具不算接線）
  const seenInj = new Set();
  for (const c of injectCandidates) {
    if (!injectKeysRead[c.key]) continue;
    const lay = classify(c.caller);
    if (lay === 'test' || lay === 'tool') continue;
    const k = c.caller + '|' + c.key + '|' + c.target;
    if (seenInj.has(k)) continue;
    seenInj.add(k);
    injectWired.push({ caller: c.caller, key: c.key, target: c.target });
    edges.push({ from: c.caller, to: c.target, type: 'inject', detail: c.key });
  }

  const layerOf = {};
  for (const f of files) layerOf[f] = classify(f);

  const isBad = (e) => {
    const a = rankOf(layerOf[e.from]);
    const b = rankOf(layerOf[e.to]);
    return a !== null && b !== null && a < b;
  };
  const violations = edges.filter((e) => isBad(e) && !EXCEPTIONS[e.from])
    .map((e) => ({ ...e, fromLayer: layerOf[e.from], toLayer: layerOf[e.to] }));
  const exceptions = edges.filter((e) => isBad(e) && EXCEPTIONS[e.from])
    .map((e) => ({ ...e, fromLayer: layerOf[e.from], toLayer: layerOf[e.to], reason: EXCEPTIONS[e.from] }));

  const byLayer = {};
  for (const f of files) byLayer[layerOf[f]] = (byLayer[layerOf[f]] || []).concat(f);

  return { files, layerOf, byLayer, edges, violations, exceptions, provides, unresolvedUmd, injectWired, injectKeysRead, missingRequire, externalEdges };
}

function formatMarkdown(r) {
  const out = [];
  out.push('# gpgpu-deps 分析結果');
  out.push('');
  out.push('檔案數：' + r.files.length);
  out.push('');
  out.push('## 每層檔案數');
  for (const layer of Object.keys(r.byLayer).sort()) out.push('- ' + layer + '：' + r.byLayer[layer].length);
  out.push('');
  out.push('## 反向依賴（下層依賴上層）違規：' + r.violations.length);
  for (const v of r.violations) {
    out.push('- [' + v.type + (v.detail ? ' ' + v.detail : '') + '] ' + v.from + '（' + v.fromLayer + '）→ ' + v.to + '（' + v.toLayer + '）');
  }
  out.push('');
  out.push('## 未分類檔案（需人工補規則）');
  for (const f of r.byLayer.unclassified || []) out.push('- ' + f);
  out.push('');
  out.push('## 依賴注入接線（呼叫端 key → 模組）');
  for (const w of r.injectWired) out.push('- ' + w.caller + ' ' + w.key + ' → ' + w.target);
  out.push('');
  out.push('## 被注入方讀取的 key（o.key.fn(…)）');
  for (const k of Object.keys(r.injectKeysRead).sort()) out.push('- ' + k + '：' + r.injectKeysRead[k]);
  out.push('');
  out.push('## UMD 未解析的 Fa* 名稱（沒有任何檔案提供）');
  for (const u of r.unresolvedUmd) out.push('- ' + u.file + ' 讀取 ' + u.name);
  out.push('');
  out.push('## 跨資料夾 require（gpu → 其他資料夾，未納入分層）');
  for (const x of r.externalEdges) out.push('- ' + x.from + ' → ' + x.to);
  out.push('');
  out.push('## require 指向不存在的檔案');
  for (const m of r.missingRequire) out.push('- ' + m.from + ' → ' + m.to);
  return out.join('\n') + '\n';
}

// 宿主依賴掃描（只看程式行，不看註解）：Electron／IPC、FloatingAssistant 名稱、嵌入全域 FA_*、瀏覽器全域、Node 內建與 process。
const HOST_PATTERNS = [
  ['electron-ipc', /require\(\s*['"]electron['"]\s*\)|ipcRenderer|ipcMain|contextBridge/],
  ['floating-assistant', /floating-assistant|FloatingAssistant/],
  ['embed-global', /\bFA_[A-Z0-9_]+_(?:SRC|FILES|HTML|JSON|LAYOUT|DATA|COUNTS|SET|EVAL_SET)\b/],
  ['browser-global', /\bwindow\.|\bdocument\.|\bnavigator\.|\bself\.postMessage|\bpostMessage\(/],
  ['node-builtin', /require\(\s*['"](?:fs|path|os|child_process|worker_threads)['"]\s*\)|\bprocess\.(?:env|stdin|stdout|argv|exit|hrtime)\b/],
];

function hostRefs(dir, fileList) {
  const out = [];
  for (const f of fileList) {
    const lines = fs.readFileSync(fileOf(dir, f) || path.join(dir, f), 'utf8').split(/\r?\n/);
    const hits = {};
    for (const ln of lines) {
      const t = ln.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
      for (const [name, re] of HOST_PATTERNS) if (re.test(ln)) hits[name] = (hits[name] || 0) + 1;
    }
    const keys = Object.keys(hits);
    if (keys.length) out.push({ file: f, hits });
  }
  return out;
}

// studio → gpu 的依賴（require('../gpu/x')、UMD 全域讀取、注入 key: 變數）。gpuDir 用來解析 Fa* 全域的提供方。
function analyzeStudio(gpuDir, studioDir) {
  const gpu = analyze(gpuDir);
  const files = fs.readdirSync(studioDir).filter((f) => /\.js$/.test(f) && fs.statSync(path.join(studioDir, f)).isFile()).sort();
  const requires = [], umd = [], inject = [], unresolvedUmd = [];
  for (const f of files) {
    const text = stripComments(fs.readFileSync(path.join(studioDir, f), 'utf8'));
    const varMod = {};
    let m;
    // W-11：工作室子模組用套件名 require('js-gpgpu/<子目錄>/<檔>')，與 FA 的 '../gpu/<檔>' 對應同一組 gpu 模組
    const reReq = /require\(\s*['"`](?:\.\.\/gpu\/|js-gpgpu\/(?:[\w-]+\/)*)([^'"`]+)['"`]\s*\)/g;
    while ((m = reReq.exec(text))) {
      const to = toModule(m[1]);
      if (!gpu.files.includes(to)) { requires.push({ from: f, to, missing: true }); continue; }
      requires.push({ from: f, to, missing: false });
    }
    const reBind = /(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"`](?:\.\.\/gpu\/|js-gpgpu\/(?:[\w-]+\/)*)([^'"`]+)['"`]\s*\)/g;
    while ((m = reBind.exec(text))) varMod[m[1]] = toModule(m[2]);
    const reKey = /\b([A-Za-z_]\w*)\s*:\s*(\w+)\b/g;
    while ((m = reKey.exec(text))) {
      if (Object.prototype.hasOwnProperty.call(varMod, m[2])) inject.push({ from: f, key: m[1], to: varMod[m[2]] });
    }
    // 直接注入：key: require('../gpu/x.js')（例如 backend_cudaweb.js 的 _deps 物件）
    const reKeyReq = /\b([A-Za-z_]\w*)\s*:\s*require\(\s*['"`]\.\.\/gpu\/([^'"`]+)['"`]\s*\)/g;
    while ((m = reKeyReq.exec(text))) inject.push({ from: f, key: m[1], to: toModule(m[2]), direct: true });
    const reUse = /\b(?:root|self|globalThis|g|win)\.(Fa[A-Z]\w*)\b/g;
    const seen = new Set();
    while ((m = reUse.exec(text))) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      if (gpu.provides[m[1]]) umd.push({ from: f, to: gpu.provides[m[1]], detail: m[1] });
    }
  }
  return { files, requires, umd, inject, host: hostRefs(studioDir, files) };
}

module.exports = { analyze, classify, formatMarkdown, RANK, hostRefs, analyzeStudio, HOST_PATTERNS };

if (require.main === module) {
  const dir = path.join(__dirname, '..', 'renderer', 'src', 'gpu');
  const r = analyze(dir);
  if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else process.stdout.write(formatMarkdown(r));
}
