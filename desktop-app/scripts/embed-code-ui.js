#!/usr/bin/env node
// 把兩份 HTML 範本轉成 renderer/src/floating-assistant.js 裡的字串常數：
//   renderer/src/code-ui.template.html     → FA_CODEUI_HTML（夾在 CODEUI-BEGIN／CODEUI-END 之間；程式碼問答匯出頁：百科／檔案／符號／問答／SQL）
//   renderer/src/pybridge/**/*.py           → FA_PYBRIDGE_FILES（夾在 PYBRIDGE-BEGIN／PYBRIDGE-END 之間；執行技能包 Python 腳本時的 API 轉接層）
//   skills/image-decompose-redraw/{SKILL.md,scripts/**/*.py} → FA_IDR_SKILL_FILES（夾在 IDRSKILL-BEGIN／IDRSKILL-END 之間；內建技能 image-decompose-redraw）
//   renderer/src/aidoc-viewer.template.html → FA_AIDOC_VIEWER_HTML（夾在 AIDOCVIEW-BEGIN／AIDOCVIEW-END 之間；/aidoc view 的互動檢視器）
// 改了範本之後執行：node scripts/embed-code-ui.js，再 node build-assistant.js。
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
// js-gpgpu 消費（DESIGN.gpgpu.move-plan.md §10.4、§12 W-9）：renderer/src/gpu/ 下的檔案若在 js-gpgpu 套件裡，改讀套件的版本。
// 位置：環境變數 FA_GPGPU_DIR，沒設就用 repo 旁邊的 js-gpgpu。套件版本必須等於 scripts/gpgpu-pin.json 的 version。
// 套件裡沒有的檔（客戶層、宿主膠水）仍讀 renderer/src/gpu/。
const GPGPU_DIR = process.env.FA_GPGPU_DIR || path.join(root, 'renderer', 'src', 'gpgpu');
function gpgpuVersionCheck() {
    const pkgFile = path.join(GPGPU_DIR, 'package.json'), pinFile = path.join(root, 'scripts', 'gpgpu-pin.json');
    if (!fs.existsSync(pkgFile)) { console.log('js-gpgpu 不存在（' + GPGPU_DIR + '），renderer/src/gpu/ 全部照舊讀取'); return null; }
    const ver = JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version;
    const pin = fs.existsSync(pinFile) ? JSON.parse(fs.readFileSync(pinFile, 'utf8')).version : null;
    if (pin !== ver) throw new Error('js-gpgpu 版本 ' + ver + ' 與 scripts/gpgpu-pin.json 的 ' + pin + ' 不符；先更新 pin 檔再嵌入');
    console.log('使用 js-gpgpu ' + ver + '：' + GPGPU_DIR);
    return ver;
}
const GPGPU_VERSION = gpgpuVersionCheck();
// 名稱 → 子目錄（js-gpgpu 的 layout.json；W-8）
const { resolvePatched } = require('./gpgpu-patch.js');
const GPGPU_PATCH_DIR = path.join(root, 'renderer', 'src', 'gpgpu-patches');
const GPGPU_LAYOUT = GPGPU_VERSION ? JSON.parse(fs.readFileSync(path.join(GPGPU_DIR, 'layout.json'), 'utf8')).modules : {};
// 離線訓練工作室（W-11）：renderer/src/studio/ 下的檔案若列在工作室子模組的 MANIFEST.tsv（非 stays-in-FA），改讀子模組的目標檔（target 欄）。
// 位置：環境變數 FA_STUDIO_DIR，沒設就用 renderer/src/studio-lib。沒有子模組時照舊讀 renderer/src/studio/。
const STUDIO_DIR = process.env.FA_STUDIO_DIR || path.join(root, 'renderer', 'src', 'studio-lib');
const STUDIO_MAP = (() => {
    const mf = path.join(STUDIO_DIR, 'MANIFEST.tsv'), map = {};
    if (!fs.existsSync(mf)) return map;
    for (const line of fs.readFileSync(mf, 'utf8').split(/\r?\n/).slice(1)) {
        const cols = line.split('\t'), src = cols[0], cat = cols[2], tgt = cols[3];
        if (!src || !tgt || cat === 'stays-in-FA') continue;
        const base = path.basename(src.replace(/\\/g, '/'));
        if (map[base]) throw new Error('工作室 MANIFEST 的檔名重複：' + base + '（嵌入只認檔名，請改名）');
        map[base] = path.join(STUDIO_DIR, tgt);
    }
    return map;
})();
function resolveSrc(...parts) {
    const abs = path.join(...parts);
    const rel = path.relative(root, abs).split(path.sep).join('/');
    const m = /^renderer\/src\/gpu\/(.+)$/.exec(rel);
    if (m && GPGPU_VERSION) {
        const file = path.basename(m[1]), name = file.replace(/\.(js|json)$/, '');
        const sub = GPGPU_LAYOUT[name];
        // 補丁疊加層優先（scripts/gpgpu-patch.js）；沒有補丁就用子模組原檔
        if (sub) { const c = resolvePatched(GPGPU_DIR, GPGPU_PATCH_DIR, sub, file); if (c) return c; }
    }
    const s = /^renderer\/src\/studio\/(.+)$/.exec(rel);
    if (s && STUDIO_MAP[path.basename(s[1])]) return STUDIO_MAP[path.basename(s[1])];
    return abs;
}
const file = resolveSrc(root, 'renderer/src/floating-assistant.js');
let src = fs.readFileSync(file, 'utf8');
const crlf = src.includes('\r\n');
if (crlf) src = src.replace(/\r\n/g, '\n');
const lit = (t) => JSON.stringify(t).split(String.fromCharCode(0x2028)).join('\u2028').split(String.fromCharCode(0x2029)).join('\u2029');
function embed(tplFile, begin, end, constName, prependFile) {
    // prependFile（可省）：先於本檔執行的來源（例如 gpu_core 需要的 kernel_gen，它掛在 self.FaKernelGen）
    const pre = prependFile ? fs.readFileSync(resolveSrc(root, prependFile), 'utf8').replace(/\r\n/g, '\n') + '\n' : '';
    const tpl = pre + fs.readFileSync(resolveSrc(root, tplFile), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* ' + begin + ' */'), b = src.indexOf('/* ' + end + ' */');
    if (a < 0 || b < 0) throw new Error('找不到 ' + begin + '／' + end + ' 標記');
    src = src.slice(0, a) + '/* ' + begin + ' */\nconst ' + constName + ' = ' + lit(tpl) + ';\n' + src.slice(b);
    console.log('已更新 ' + constName + '（' + tpl.length + ' 字元）');
}
embed('renderer/src/code-ui.template.html', 'CODEUI-BEGIN', 'CODEUI-END', 'FA_CODEUI_HTML');
embed('renderer/src/aidoc-viewer.template.html', 'AIDOCVIEW-BEGIN', 'AIDOCVIEW-END', 'FA_AIDOC_VIEWER_HTML');
embed('renderer/src/catalog/extract_py.py', 'CATPY-BEGIN', 'CATPY-END', 'FA_CATALOG_EXTRACT_PY');
embed('renderer/src/catalog/probe_py.py', 'CATPROBEPY-BEGIN', 'CATPROBEPY-END', 'FA_CATALOG_PROBE_PY');
embed('renderer/src/catalog/eval/selection_set.json', 'CATEVALSET-BEGIN', 'CATEVALSET-END', 'FA_CATALOG_EVAL_SET_JSON');
embed('renderer/src/catalog/data/unit_intents.json', 'CATINTENTS-BEGIN', 'CATINTENTS-END', 'FA_CATALOG_INTENTS_JSON');
function embedPyBridge() {
    const dir = resolveSrc(root, 'renderer/src/pybridge');
    const out = {};
    (function walk(d, rel) { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n), r = rel ? rel + '/' + n : n; if (fs.statSync(p).isDirectory()) { if (n !== '__pycache__') walk(p, r); } else if (/\.py$/.test(n) && !/^pyopencl_backend\/(?:.*_test\.py|gen_cl_enums\.py|verify_enums\.py|fixtures\/.*)$/.test(r)) out[r] = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } })(dir, '');   // pyopencl_backend 的測試與產生器工具不嵌入
    // GUI 範本庫（renderer/src/guitpl/lib 的 .jsonl 與 .py）也放進同一份：模擬器裡 guitpl.py 預設到同層的 guitpl_lib/ 找範本
    const libDir = resolveSrc(root, 'renderer/src/guitpl/lib');
    if (fs.existsSync(libDir)) (function walk(d, rel) { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n), r = rel ? rel + '/' + n : n; if (fs.statSync(p).isDirectory()) { if (n !== '__pycache__') walk(p, r); } else if (/\.(py|jsonl|ya?ml)$/.test(n)) out['guitpl_lib/' + r] = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } })(libDir, '');
    const a = src.indexOf('/* PYBRIDGE-BEGIN */'), b = src.indexOf('/* PYBRIDGE-END */');
    if (a < 0 || b < 0) throw new Error('找不到 PYBRIDGE 標記');
    src = src.slice(0, a) + '/* PYBRIDGE-BEGIN */\nconst FA_PYBRIDGE_FILES = ' + lit(out) + ';\n' + src.slice(b);
    console.log('已更新 FA_PYBRIDGE_FILES（' + Object.keys(out).join('、') + '）');
}
embedPyBridge();
// run terminal 預設資料夾的範例（renderer/src/examples/{python,node,llc,cpp}/**；不含 _ 開頭的測試台與產生器）→ FA_PY_EXAMPLES（相對 examples 的路徑 → 內容；二進位的 .mid 存成 <路徑>.b64 的 base64，播種時還原）
function embedPyExamples() {
    const dir = resolveSrc(root, 'renderer/src/examples');
    const out = {};
    (function walk(d, rel) { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n), r = rel ? rel + '/' + n : n; if (fs.statSync(p).isDirectory()) { if (n !== 'out' && n !== '__pycache__' && r !== 'cpp/tools') walk(p, r); } else if (/\.(mid|exe)$/.test(n) && !n.startsWith('_')) out[r + '.b64'] = fs.readFileSync(p).toString('base64'); else if ((/\.(py|js|ll|c|cpp|h)$/.test(n) || n === 'README.md' || (n === 'Makefile' && r.startsWith('cpp/'))) && !n.startsWith('_') && !/\.test\.js$/.test(n)) out[r] = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } })(dir, '');
    // 32 位元 Linux 的小程式：直接用執行器測試的那一份（不另外複製二進位檔）
    const wineDir = resolveSrc(root, 'renderer/src/winewasm/samples');
    for (const n of fs.readdirSync(wineDir).sort()) {
        const p = path.join(wineDir, n);
        if (/\.elf$/.test(n)) out['linux32/' + n.replace(/\.elf$/, '') + '.b64'] = fs.readFileSync(p).toString('base64');
        else if (/^(intcalc|strproc|sort|filecat|filecopy|mmapfill)\.c$|^nolibc\.h$/.test(n)) out['linux32/' + n] = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    }
    out['linux32/README.md'] = fs.readFileSync(path.join(resolveSrc(root, 'renderer/src/winewasm'), 'EXAMPLES.md'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* PYEXAMPLES-BEGIN */'), b = src.indexOf('/* PYEXAMPLES-END */');
    if (a < 0 || b < 0) throw new Error('找不到 PYEXAMPLES 標記');
    src = src.slice(0, a) + '/* PYEXAMPLES-BEGIN */\nconst FA_PY_EXAMPLES = ' + lit(out) + ';\n' + src.slice(b);
    console.log('已更新 FA_PY_EXAMPLES（' + Object.keys(out).length + ' 個檔案）');
}
embedPyExamples();
function embedIdrSkill() {
    // 內建技能 image-decompose-redraw：SKILL.md＋scripts/**/*.py（不含 tests）
    const dir = resolveSrc(root, 'skills/image-decompose-redraw');
    const out = {};
    out['SKILL.md'] = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    (function walk(d, rel) { for (const n of fs.readdirSync(d).sort()) { const p = path.join(d, n), r = rel ? rel + '/' + n : n; if (fs.statSync(p).isDirectory()) { if (n !== '__pycache__') walk(p, r); } else if (/\.py$/.test(n)) out[r] = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } })(path.join(dir, 'scripts'), 'scripts');
    const a = src.indexOf('/* IDRSKILL-BEGIN */'), b = src.indexOf('/* IDRSKILL-END */');
    if (a < 0 || b < 0) throw new Error('找不到 IDRSKILL 標記');
    src = src.slice(0, a) + '/* IDRSKILL-BEGIN */\nconst FA_IDR_SKILL_FILES = ' + lit(out) + ';\n' + src.slice(b);
    console.log('已更新 FA_IDR_SKILL_FILES（' + Object.keys(out).length + ' 個檔案）');
}
embedIdrSkill();
// GUI 橋接協定核心（renderer/src/gui/gui_bridge.js，純函式、UMD）：整份原始碼當字串嵌入，執行時用 new Function 載入。
// 不放在 renderer/src 之外的目錄：renderer/src/** 不進安裝包，這裡嵌進 floating-assistant.js 之後才會進安裝包與熱更新。
embed('renderer/src/gui/gui_bridge.js', 'GUIBRIDGE-BEGIN', 'GUIBRIDGE-END', 'FA_GUI_BRIDGE_SRC');
// GUI 繪製器（renderer/src/gui/gui_render.js，DOM 用 textContent，不用 innerHTML）：同上，嵌入後執行時載入。
embed('renderer/src/gui/gui_render.js', 'GUIRENDER-BEGIN', 'GUIRENDER-END', 'FA_GUI_RENDER_SRC');
// zenity 參數解析與對話框建構（renderer/src/gui/zenity.js，純函式，winetricks 相容）：同上，嵌入後執行時載入。
embed('renderer/src/gui/zenity.js', 'GUIZENITY-BEGIN', 'GUIZENITY-END', 'FA_GUI_ZENITY_SRC');
// WebNN 推論裝置選擇（純函式、UMD）：整份原始碼嵌入，執行時用 new Function 載入成 window.FaWebnnDevice（renderer/src/offline/webnn_device.js）。
embed('renderer/src/offline/webnn_device.js', 'WEBNNDEV-BEGIN', 'WEBNNDEV-END', 'FA_WEBNN_DEVICE_SRC');
// WebGPU 核心 cudaweb（renderer/src/gpu/gpu_core.js，DESIGN.webgpu-cuda.md 第一階段）：UMD 原始碼字串，執行時用 new Function 載入（window.FaGpuCore）。
// G1：kernel_gen.js 先嵌入同一段字串（UMD，瀏覽器掛在 self.FaKernelGen），gpu_core 的 kg() 再取用，不另寫一份。
embed('renderer/src/gpu/gpu_core.js', 'GPUCORE-BEGIN', 'GPUCORE-END', 'FA_GPU_CORE_SRC', 'renderer/src/gpu/kernel_gen.js');
// GPU 相容層的執行前準備（renderer/src/gpu/gpu_preload.js）：掃描腳本的墊片 import、先載入 numpy、安裝失敗的可見訊息。UMD，用 new Function 載入。
embed('renderer/src/gpu/gpu_preload.js', 'GPUPRE-BEGIN', 'GPUPRE-END', 'FA_GPU_PRELOAD_SRC');
// GPU 版 lm_head 服務（離線模型推論接線，DESIGN.webgpu-cuda.md §7.3）：gpu_core（已有 window.FaGpuCore）＋nn_ops＋infer_ops＋head_service 串成一段 CommonJS 原始碼，
// 用最小 require 墊片執行，new Function(FA_HEAD_SRC)() 回傳 FaHeadService（./gpu_core.js 對應到呼叫端先載入好的 window.FaGpuCore）。
// llm_full 的 cudaweb 全參數步（nn_ops＋full_param_step_device 串成一段 CommonJS，require 墊片；gpu_core 取已載入的 window.FaGpuCore）。
// new Function(FA_LLMFULL_GPU_SRC)() 回傳 { nn, fps }。見 renderer/src/studio/llm_full_run.js 的注入點。
// 依 require('./x.js') 取閉包：缺一個模組執行時就 '沒有模組'（2026-11-29 實機發現 mm_geom 漏掉）
// 依 require('./x.js') 取閉包：缺一個模組執行時就「沒有模組」（2026-11-29 實機發現 mm_geom 漏掉，llm_full 的 cudaweb 整條路徑不能跑）
// 額外模組：不在 gpu 目錄、但嵌入區塊會 require 到的檔案（模組名 → 來源路徑，相對於 root）
const EXTRA_MODULES = {
    'llm_full_data': 'renderer/src/studio/llm_full_data.js',   // gpu/full_param_step_device.js 的 warmSmallStep 會懶載入它
    'moss_gpu_runners': 'renderer/src/tts/moss_gpu_runners.js',
    // 原生子程序共用的生成參數與提示樣板（唯一實作在根目錄；gpu/nr_gen_params.js 只是 node 測試的轉接，不嵌入）
    'nr_gen_params': 'nr-gen-params.js',
    'nr_template': 'nr-template.js',
    'llm_web_core': 'renderer/src/studio/llm_web_core.js',
    // W-6：訓練檔由 gpu/ 移到 studio/training/（模組名不變，嵌入 shim 只看檔名）
    'train_fused': 'renderer/src/studio/training/train_fused.js',
    'train_step_device': 'renderer/src/studio/training/train_step_device.js',
    'full_param_fused': 'renderer/src/studio/training/full_param_fused.js',
    'full_param_step_device': 'renderer/src/studio/training/full_param_step_device.js',
};
function moduleFile(dir, n) {
    if (EXTRA_MODULES[n]) return resolveSrc(root, EXTRA_MODULES[n]);   // 經過 resolveSrc：studio 檔改讀子模組
    return resolveSrc(root, 'renderer/src/' + dir + '/' + n + '.js');
}
// 讀模組原始碼供嵌入：js-gpgpu 套件的 require 對映回 FA 的 gpu 模組（嵌入的 req 墊片只認相對路徑；見 embedStudio 的 rd）
function readMod(f) {
    return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').replace(/require\((['"])js-gpgpu\/(?:[\w-]+\/)*([\w-]+\.js)\1\)/g, 'require($1../gpu/$2$1)');
}
// 取閉包：從 entries 出發，依 require 追到所有相依模組（任意層的 ./ ../ 與子目錄名；只取檔名當模組名）
// 只收「同目錄」「套件 layout 內」「EXTRA_MODULES」的模組；跨到 studio 等其他地方的 require 若不在 EXTRA 內就不收，
// 由 embed-closure-check.js 在建置時檢出（缺就失敗，不靜默）。
function closureOf(dir, entries) {
    const out = []; const seen = new Set(); const q = entries.slice();
    while (q.length) {
        const n = q.shift(); if (seen.has(n)) continue; seen.add(n);
        // gpu_core 不進閉包：req 墊片把它特例成呼叫端先載入的 self.FaGpuCore（見各區塊的 req 墊片）
        if (n === 'gpu_core') continue;
        const f = moduleFile(dir, n);
        if (!fs.existsSync(f)) throw new Error('closureOf 找不到 ' + n + '（' + f + '）');
        out.push(n);
        const txt = fs.readFileSync(f, 'utf8');
        const re = /require\(['"](?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js['"]\)/g; let m;
        while ((m = re.exec(txt))) {
            if (GPGPU_LAYOUT[m[1]] || EXTRA_MODULES[m[1]] || fs.existsSync(path.join(root, 'renderer', 'src', dir, m[1] + '.js'))) q.push(m[1]);
        }
    }
    return out;
}
(function embedLlmFullGpu() {
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    let s = 'const MODS = {};\n';
    for (const n of closureOf('gpu', ['gpu_pool', 'nn_ops', 'train_fused', 'train_step_device', 'full_param_step_device', 'llm_full_data', 'device_pick']).filter((x) => x !== 'gpu_core')) s += 'MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + readMod(moduleFile('gpu', n)).replace(/\r\n/g, '\n') + '\n};\n';
    s += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (n === 'gpu_core') { if (!self.FaGpuCore) throw new Error('FaGpuCore 還沒載入'); return self.FaGpuCore; } if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
    s += "return { nn: req('nn_ops'), fps: req('full_param_step_device') };";
    const a = src.indexOf('/* LLMFULLGPU-BEGIN */'), b = src.indexOf('/* LLMFULLGPU-END */');
    if (a < 0 || b < 0) throw new Error('找不到 LLMFULLGPU 標記');
    src = src.slice(0, a) + '/* LLMFULLGPU-BEGIN */\nconst FA_LLMFULL_GPU_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_LLMFULL_GPU_SRC（' + s.length + ' 字元）');
})();
(function embedHeadSvc() {
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    let s = 'const MODS = {};\n';
    for (const n of closureOf('gpu', ['gpu_pool', 'nn_ops', 'infer_ops', 'onnx_lite', 'head_service'])) s +='MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + readMod(moduleFile('gpu', n)).replace(/\r\n/g, '\n') + '\n};\n';
    s += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (n === 'gpu_core') { if (!self.FaGpuCore) throw new Error('FaGpuCore 還沒載入'); return self.FaGpuCore; } if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
    s += "return req('head_service');";
    const a = src.indexOf('/* HEADSVC-BEGIN */'), b = src.indexOf('/* HEADSVC-END */');
    if (a < 0 || b < 0) throw new Error('找不到 HEADSVC 標記');
    src = src.slice(0, a) + '/* HEADSVC-BEGIN */\nconst FA_HEAD_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_HEAD_SRC（' + s.length + ' 字元）');
})();
// 32 位元 Linux 程式執行器（renderer/src/winewasm）：五個模組（含 vma）串成一段給 Worker 用的原始碼（各自掛在 self 上）
(function embedWine() {
    const s = ['wasm_emit', 'x86_subset', 'x86_jit', 'vma', 'linux_abi'].map((n) => fs.readFileSync(resolveSrc(root, 'renderer/src/winewasm/' + n + '.js'), 'utf8').replace(/\r\n/g, '\n')).join('\n;\n');
    const a = src.indexOf('/* WINE-BEGIN */'), b = src.indexOf('/* WINE-END */');
    if (a < 0 || b < 0) throw new Error('找不到 WINE 標記');
    src = src.slice(0, a) + '/* WINE-BEGIN */\nconst FA_WINE_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_WINE_SRC（' + s.length + ' 字元）');
})();
// Windows 主控台程式（.exe）執行器（renderer/src/winewasm/wine-native）：Wine 10 的 Unix 側＋wineserver（wasm）加 x86 直譯器，打包成一段給 Worker 用的原始碼。
// 資產（wasm、內建 PE dll、登錄檔）不內嵌，執行時依 manifest 下載並驗證 SHA-256。
(function embedWineConsole() {
    const { build } = require(resolveSrc(root, 'renderer/src/winewasm/wine-native/tools/build_web_runtime.js'));
    const s = build().out.replace(/\r\n/g, '\n');
    const a = src.indexOf('/* WINECON-BEGIN */'), b = src.indexOf('/* WINECON-END */');
    if (a < 0 || b < 0) throw new Error('找不到 WINECON 標記');
    src = src.slice(0, a) + '/* WINECON-BEGIN */\nconst FA_WINE_CONSOLE_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_WINE_CONSOLE_SRC（' + s.length + ' 字元）');
})();
// Qwen3 q8 整段 GPU 解碼（DESIGN.webgpu-cuda.md §7.13）：nn_ops＋infer_ops＋onnx_lite＋attn_ops＋qwen_decode＋qwen_gpu 串成一段 CommonJS 原始碼，
// new Function(FA_QWEN_SRC)() 回傳 { decode: FaQwenDecode, gpu: FaQwenGpu }（./gpu_core.js 對應到呼叫端先載入好的 window.FaGpuCore）。
(function embedQwenGpu() {
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    let s = 'const MODS = {};\n';
    for (const n of closureOf('gpu', ['gpu_pool', 'nn_ops', 'infer_ops', 'onnx_lite', 'attn_ops', 'qwen_decode', 'qwen_decode_q4', 'qwen_gpu', 'qwen_chat', 'device_pick', 'gpu_mem', 'qwen_models', 'nr_gen_params', 'nr_template', 'llm_web_core', 'conv_ops', 'whisper_enc', 'whisper_gpu', 'whisper_attach', 'mm_ops', 'mm_geom', 'cpu_share', 'cpu_gemm', 'cpu_gemm_wasm', 'cpu_gemm_rows', 'cpu_gemm_offload', 'gpu_async_queue', 'mp_core', 'hetero_split', 'hetero_rates', 'hetero_rates_idb', 'kernel_select', 'mm_subgroup', 'mm_splitk', 'q8mm_splitk', 'conv_im2col', 'attn_splitkv', 'variant_race', 'profile_priors', 'variant_table', 'onnx_ops_more', 'onnx_interp', 'graph_session', 'bench_core', 'bench_run', 'llm_arch', 'llm_skeleton', 'llm_skeleton_gpu'])) s += 'MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + readMod(moduleFile('gpu', n)).replace(/\r\n/g, '\n') + '\n};\n';
    // 原生子程序共用的生成參數與提示樣板（唯一實作在根目錄；renderer/src/gpu/nr_gen_params.js 只是 node 測試的轉接，不嵌入）
    s += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (n === 'gpu_core') { if (!self.FaGpuCore) throw new Error('FaGpuCore 還沒載入'); return self.FaGpuCore; } if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
    s += "return { decode: req('qwen_decode'), q4: req('qwen_decode_q4'), gpu: req('qwen_gpu'), chat: req('qwen_chat'), llmweb: req('llm_web_core'), whisper: { enc: req('whisper_enc'), gpu: req('whisper_gpu'), attach: req('whisper_attach') }, graph: req('graph_session'), tpl: req('nr_template'), pick: req('device_pick'), mem: req('gpu_mem'), models: req('qwen_models'), nn: req('nn_ops'), mm: req('mm_ops'), cpuShare: req('cpu_share'), cpuGemm: req('cpu_gemm'), gpuAsync: req('gpu_async_queue'), mpCore: req('mp_core'), hetero: req('hetero_split'), heteroRates: req('hetero_rates'), heteroIdb: req('hetero_rates_idb'), benchCore: req('bench_core'), bench: req('bench_run'), kernel: req('kernel_select'), race: req('variant_race'), priors: req('profile_priors'), vt: req('variant_table'), llmArch: req('llm_arch'), llmSkel: req('llm_skeleton'), llmSkelGpu: req('llm_skeleton_gpu') };";
    const a = src.indexOf('/* QWENGPU-BEGIN */'), b = src.indexOf('/* QWENGPU-END */');
    if (a < 0 || b < 0) throw new Error('找不到 QWENGPU 標記');
    src = src.slice(0, a) + '/* QWENGPU-BEGIN */\nconst FA_QWEN_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_QWEN_SRC（' + s.length + ' 字元）');
})();
// 視窗主機（renderer/src/gui/gui_host.js，不直接碰 DOM 細節，render 與 bridge 由呼叫端傳入）：同上。
embed('renderer/src/gui/gui_host.js', 'GUIHOST-BEGIN', 'GUIHOST-END', 'FA_GUI_HOST_SRC');
// 音訊主機（renderer/src/gui/audio_host.js）：程式（pygame.mixer、fa_audio、node 的 audio）送來的 PCM／聲音檔，頁面用 Web Audio 真的播出來
embed('renderer/src/gui/audio_host.js', 'GUIAUDIO-BEGIN', 'GUIAUDIO-END', 'FA_GUI_AUDIO_SRC');
// GUI 的 Python 工作者（renderer/src/gui/py_worker.js）與非同步判斷（py_async.js）：同上，嵌入後執行時載入。
embed('renderer/src/gui/py_worker.js', 'GUIPYWORKER-BEGIN', 'GUIPYWORKER-END', 'FA_GUI_PYWORKER_SRC');
embed('renderer/src/gui/py_async.js', 'GUIPYASYNC-BEGIN', 'GUIPYASYNC-END', 'FA_GUI_PYASYNC_SRC');
// JavaScript 程式的沙盒執行器（renderer/src/gui/js_program.js）：`node 檔案.js` 在 sandbox="allow-scripts" 的 iframe 裡跑，同上。
embed('renderer/src/gui/js_program.js', 'GUIJSPROGRAM-BEGIN', 'GUIJSPROGRAM-END', 'FA_GUI_JSPROGRAM_SRC');
// 讀取帳本（renderer/src/agent/read_ledger.js，純函式、UMD）：分頁讀取沒讀完就不接受最終回答。同上，嵌入後執行時用 new Function 載入。
embed('renderer/src/agent/read_ledger.js', 'READLEDGER-BEGIN', 'READLEDGER-END', 'FA_READ_LEDGER_SRC');
// JSONL 分頁器（renderer/src/agent/jsonl_pager.js，純函式、UMD）：超大的記錄清單回應一頁一頁（每行一筆）給模型。同上，嵌入後用 new Function 載入。
embed('renderer/src/agent/jsonl_pager.js', 'JSONLPAGER-BEGIN', 'JSONLPAGER-END', 'FA_JSONL_PAGER_SRC');
embed('renderer/src/agent/web_blocks.js', 'WEBBLOCKS-BEGIN', 'WEBBLOCKS-END', 'FA_WEB_BLOCKS_SRC');
// 大段暫存的磁碟層（chunk_store.js，UMD）與策略（big_stash.js，UMD）：步驟 3，嵌入後用 new Function 載入。
embed('renderer/src/agent/chunk_store.js', 'CHUNKSTORE-BEGIN', 'CHUNKSTORE-END', 'FA_CHUNK_STORE_SRC');
embed('renderer/src/agent/big_stash.js', 'BIGSTASH-BEGIN', 'BIGSTASH-END', 'FA_BIG_STASH_SRC');
// 對話樹（renderer/src/chat/chat_tree.js，純函式、UMD）：子對話的索引欄位、側欄樹狀、@ 指名解析。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/chat_tree.js', 'CHATTREE-BEGIN', 'CHATTREE-END', 'FA_CHAT_TREE_SRC');
// 批次刪除子對話的純函式（renderer/src/chat/chat_delete.js，UMD）：子對話 S7，計畫要刪哪些、跳過哪些。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/chat_delete.js', 'CHATDELETE-BEGIN', 'CHATDELETE-END', 'FA_CHAT_DELETE_SRC');
// 本地話題偵測（renderer/src/chat/topic_local.js，純函式、UMD）：子對話 S2，取代每則訊息等模型判斷話題轉移。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/topic_local.js', 'TOPICLOCAL-BEGIN', 'TOPICLOCAL-END', 'FA_TOPIC_LOCAL_SRC');
// 子對話交接內文（renderer/src/chat/handoff.js，純函式、UMD）：子對話 S3，開子對話時產生標題與交接內文。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/handoff.js', 'SUBCHATHANDOFF-BEGIN', 'SUBCHATHANDOFF-END', 'FA_SUBCHAT_HANDOFF_SRC');
// 子對話狀態模型（renderer/src/chat/sub_status.js，純函式、UMD）：子對話 S4，status 轉換與連結卡片文字。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/sub_status.js', 'SUBCHATSTATUS-BEGIN', 'SUBCHATSTATUS-END', 'FA_SUBCHAT_STATUS_SRC');
// 工具呼叫與結果的執行紀錄框（renderer/src/chat/tool_run.js，純函式、UMD）：沒配到領域時，連續的工具呼叫與結果收進同一框（畫面與匯出）。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/tool_run.js', 'TOOLRUN-BEGIN', 'TOOLRUN-END', 'FA_TOOL_RUN_SRC');
// 排程器的時間規則與任務儲存（renderer/src/schedule/schedule_core.js，純函式、UMD）：排程器接線在 floating-assistant.js 的 _schedEngine()。
embed('renderer/src/schedule/schedule_core.js', 'SCHEDULECORE-BEGIN', 'SCHEDULECORE-END', 'FA_SCHEDULE_CORE_SRC');
// 沒配到領域的退路（renderer/src/chat/fallback_domain.js，純函式、UMD）：有預設領域用預設領域，沒有才用最簡領域 general。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/fallback_domain.js', 'FALLBACKDOM-BEGIN', 'FALLBACKDOM-END', 'FA_FALLBACK_DOMAIN_SRC');
// 根層級路由門檻的訊息（renderer/src/chat/route_deadline.js，純函式、UMD）：門檻到了改用字詞比對，路由器晚回只記紀錄。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/route_deadline.js', 'ROUTEDEADLINE-BEGIN', 'ROUTEDEADLINE-END', 'FA_ROUTE_DEADLINE_SRC');
// 根層級路由器回應的請求參數與判讀（renderer/src/chat/router_reply.js，純函式、UMD）：推理關掉、解析失敗不整輪重問。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/router_reply.js', 'ROUTERREPLY-BEGIN', 'ROUTERREPLY-END', 'FA_ROUTER_REPLY_SRC');
// 遠端收件對話（renderer/src/chat/remote_inbox.js，純函式、UMD）：子對話 S6，遠端需求統一成子對話。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/remote_inbox.js', 'REMOTEINBOX-BEGIN', 'REMOTEINBOX-END', 'FA_REMOTE_INBOX_SRC');
// 送出佇列（renderer/src/chat/send_queue.js，純函式、UMD）：忙碌時送出排隊、Send Now 插隊。同上，嵌入後用 new Function 載入。
embed('renderer/src/chat/send_queue.js', 'SENDQUEUE-BEGIN', 'SENDQUEUE-END', 'FA_SEND_QUEUE_SRC');
// 訓練結果回饋核心（renderer/src/training-bridge/feedback_core.js，純函式、UMD）：訓練事件→AI 對話，摘要硬上限 1500 字元、忙碌只排隊。同上，嵌入後用 new Function 載入。接線區塊 TRAINFB-WIRE 是手寫的，不在這裡生成。
embed('renderer/src/training-bridge/feedback_core.js', 'TRAINFB-BEGIN', 'TRAINFB-END', 'FA_TRAIN_FB_SRC');
function embedBehavior() {
    const data = require('./behavior-data.js').load(root);
    const a = src.indexOf('/* BEHAVIOR-BEGIN */'), b = src.indexOf('/* BEHAVIOR-END */');
    if (a < 0 || b < 0) throw new Error('找不到 BEHAVIOR 標記');
    src = src.slice(0, a) + '/* BEHAVIOR-BEGIN */\nconst FA_BEHAVIOR_DATA = ' + lit(data) + ';\n' + src.slice(b);
    console.log('已更新 FA_BEHAVIOR_DATA（' + Object.keys(data.patterns.categories).length + ' 個行為分類）');
}
embedBehavior();
function embedBeh2() {
    const dir = resolveSrc(root, 'renderer/src/behavior');
    const parts = ['engine_1_core.js', 'engine_2_scan.js', 'engine_3_narrative.js', 'engine_4_analyze.js', 'engine_5_api.js'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')).join('\n');
    const a = src.indexOf('/* BEH2-BEGIN */'), b = src.indexOf('/* BEH2-END */');
    if (a < 0 || b < 0) throw new Error('找不到 BEH2 標記');
    src = src.slice(0, a) + '/* BEH2-BEGIN */\nconst FaBeh2 = (function () {\n\'use strict\';\n' + parts + '\n})();\n' + src.slice(b);
    console.log('已更新 FaBeh2（' + parts.length + ' 字元）');
}
embedBeh2();
function embedRefs() {
    const data = require('./refs-dsl.js').build(resolveSrc(root, 'renderer/src/refs'));
    const engine = fs.readFileSync(resolveSrc(root, 'renderer/src/refs/ref_engine.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* REF-BEGIN */'), b = src.indexOf('/* REF-END */');
    if (a < 0 || b < 0) throw new Error('找不到 REF 標記');
    src = src.slice(0, a) + '/* REF-BEGIN */\nconst FA_REF_DATA = ' + lit(data) + ';\nconst FaRef = (function () {\n\'use strict\';\n' + engine + '\n})();\n' + src.slice(b);
    const st = require('./refs-dsl.js') && data;
    console.log('已更新 FA_REF_DATA／FaRef（錯誤碼 ' + Object.values(data.errors).reduce((n, l) => n + l.length, 0) + '、命令 ' + Object.keys(data.commands).length + '、pragma ' + data.pragmas.length + '）');
}
embedRefs();
function embedAnnot() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/annotator/annot_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* ANNOT-BEGIN */'), b = src.indexOf('/* ANNOT-END */');
    if (a < 0 || b < 0) throw new Error('找不到 ANNOT 標記');
    // 核心是 UMD：包一層讓它走「掛到 self」那條路（module 設為 undefined），再把結果取出來
    src = src.slice(0, a) + '/* ANNOT-BEGIN */\nconst FaAnnot = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaAnnot;\n})();\n' + src.slice(b);
    console.log('已更新 FaAnnot（' + core.length + ' 字元）');
}
embedAnnot();
function embedSkin() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/skin/skin_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* SKIN-BEGIN */'), b = src.indexOf('/* SKIN-END */');
    if (a < 0 || b < 0) throw new Error('找不到 SKIN 標記');
    src = src.slice(0, a) + '/* SKIN-BEGIN */\nconst FaSkin = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaSkin;\n})();\n' + src.slice(b);
    console.log('已更新 FaSkin（' + core.length + ' 字元）');
}
embedSkin();
function embedVlm() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/vlm/vlm_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* VLM-BEGIN */'), b = src.indexOf('/* VLM-END */');
    if (a < 0 || b < 0) throw new Error('找不到 VLM 標記');
    src = src.slice(0, a) + '/* VLM-BEGIN */\nconst FaVlm = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaVlm;\n})();\n' + src.slice(b);
    console.log('已更新 FaVlm（' + core.length + ' 字元）');
}
embedVlm();
function embedZhTts() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/tts/zh_g2p.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* ZHTTS-BEGIN */'), b = src.indexOf('/* ZHTTS-END */');
    if (a < 0 || b < 0) throw new Error('找不到 ZHTTS 標記');
    src = src.slice(0, a) + '/* ZHTTS-BEGIN */\nconst FaZhTts = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaZhTts;\n})();\n' + src.slice(b);
    console.log('已更新 FaZhTts（' + core.length + ' 字元）');
}
embedZhTts();
function embedVoiceSample() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/tts/voice_sample.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* VSAMPLE-BEGIN */'), b = src.indexOf('/* VSAMPLE-END */');
    if (a < 0 || b < 0) throw new Error('找不到 VSAMPLE 標記');
    src = src.slice(0, a) + '/* VSAMPLE-BEGIN */\nconst FaVoiceSample = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaVoiceSample;\n})();\n' + src.slice(b);
    console.log('已更新 FaVoiceSample（' + core.length + ' 字元）');
}
embedVoiceSample();
function embedVoiceRecording() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/tts/voice_recording.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* VREC-BEGIN */'), b = src.indexOf('/* VREC-END */');
    if (a < 0 || b < 0) throw new Error('找不到 VREC 標記');
    src = src.slice(0, a) + '/* VREC-BEGIN */\nconst FaVoiceRecording = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaVoiceRecording;\n})();\n' + src.slice(b);
    console.log('已更新 FaVoiceRecording（' + core.length + ' 字元）');
}
embedVoiceRecording();
function embedVoiceClean() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/tts/voice_clean.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* VCLEAN-BEGIN */'), b = src.indexOf('/* VCLEAN-END */');
    if (a < 0 || b < 0) throw new Error('找不到 VCLEAN 標記');
    src = src.slice(0, a) + '/* VCLEAN-BEGIN */\nconst FaVoiceClean = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaVoiceClean;\n})();\n' + src.slice(b);
    console.log('已更新 FaVoiceClean（' + core.length + ' 字元）');
}
embedVoiceClean();
function embedTtsPron() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/tts/pronunciation.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* TTSPRON-BEGIN */'), b = src.indexOf('/* TTSPRON-END */');
    if (a < 0 || b < 0) throw new Error('找不到 TTSPRON 標記');
    src = src.slice(0, a) + '/* TTSPRON-BEGIN */\nconst FaTtsPron = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaTtsPron;\n})();\n' + src.slice(b);
    console.log('已更新 FaTtsPron（' + core.length + ' 字元）');
}
embedTtsPron();
// MOSS 的選用 WebGPU 管線（DESIGN.webgpu-cuda.md §7.14）：gpu/ 底下的模組加 tts/moss_gpu_runners.js 串成 CommonJS 原始碼，在 MOSS worker 裡 new Function(FA_MOSS_GPU_SRC)() 取得 { load, makeRunners }；
// 另需先 new Function(FA_GPU_CORE_SRC)()（worker 的 self.FaGpuCore）。
(function embedMossGpu() {
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    let s = 'const MODS = {};\n';
    for (const n of closureOf('gpu', ['nn_ops', 'onnx_lite', 'moss_decoder', 'moss_gpu', 'moss_gpu_batch', 'moss_local', 'moss_sampling'])) s += 'MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + readMod(moduleFile('gpu', n)).replace(/\r\n/g, '\n') + '\n};\n';
    s += 'MODS["moss_gpu_runners"] = function (module, exports, require) {\n' + rd('renderer/src/tts/moss_gpu_runners.js') + '\n};\n';
    s += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (n === 'gpu_core') { if (!self.FaGpuCore) throw new Error('FaGpuCore 還沒載入'); return self.FaGpuCore; } if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
    s += "return req('moss_gpu_runners');";
    const a = src.indexOf('/* MOSSGPU-BEGIN */'), b = src.indexOf('/* MOSSGPU-END */');
    if (a < 0 || b < 0) throw new Error('找不到 MOSSGPU 標記');
    src = src.slice(0, a) + '/* MOSSGPU-BEGIN */\nconst FA_MOSS_GPU_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_MOSS_GPU_SRC（' + s.length + ' 字元）');
})();
// midigenai 的選用 WebGPU 解碼（DESIGN.webgpu-cuda.md §7.15）：nn_ops＋onnx_lite＋matmulnbits_ref／gpu＋midi_decoder＋midi_session 串成 CommonJS 原始碼，
// new Function(FA_MIDI_GPU_SRC)() 取得 { dec, gpu, sess }（./gpu_core.js 對應到呼叫端先載入好的 window.FaGpuCore）。
(function embedMidiGpu() {
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    let s = 'const MODS = {};\n';
    for (const n of closureOf('gpu', ['nn_ops', 'onnx_lite', 'matmulnbits_ref', 'matmulnbits_gpu', 'midi_decoder', 'midi_gpu', 'midi_session'])) s += 'MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + readMod(moduleFile('gpu', n)).replace(/\r\n/g, '\n') + '\n};\n';
    s += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (n === 'gpu_core') { if (!self.FaGpuCore) throw new Error('FaGpuCore 還沒載入'); return self.FaGpuCore; } if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
    s += "return { dec: req('midi_decoder'), gpu: req('matmulnbits_gpu'), ops: req('midi_gpu'), sess: req('midi_session') };";
    const a = src.indexOf('/* MIDIGPU-BEGIN */'), b = src.indexOf('/* MIDIGPU-END */');
    if (a < 0 || b < 0) throw new Error('找不到 MIDIGPU 標記');
    src = src.slice(0, a) + '/* MIDIGPU-BEGIN */\nconst FA_MIDI_GPU_SRC = ' + lit(s) + ';\n' + src.slice(b);
    console.log('已更新 FA_MIDI_GPU_SRC（' + s.length + ' 字元）');
})();
function embedMoss() {
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    const core = rd('renderer/src/tts/moss_core.js'), worker = rd('renderer/src/tts/moss_worker.js');
    let a = src.indexOf('/* MOSS-BEGIN */'), b = src.indexOf('/* MOSS-END */'); if (a < 0 || b < 0) throw new Error('找不到 MOSS 標記');
    src = src.slice(0, a) + '/* MOSS-BEGIN */\nconst FaMossTts = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaMossTts;\n})();\n' + src.slice(b);
    a = src.indexOf('/* MOSSWORKER-BEGIN */'); b = src.indexOf('/* MOSSWORKER-END */'); if (a < 0 || b < 0) throw new Error('找不到 MOSSWORKER 標記');
    src = src.slice(0, a) + '/* MOSSWORKER-BEGIN */\nconst FA_MOSS_WORKER_SRC = ' + JSON.stringify(core + '\n' + worker).split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029') + ';\n' + src.slice(b);
    console.log('已更新 FaMossTts 與 MOSS worker（' + (core.length + worker.length) + ' 字元）');
}
embedMoss();
function embedRecipe() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/recipe/recipe_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* RECIPE-BEGIN */'), b = src.indexOf('/* RECIPE-END */');
    if (a < 0 || b < 0) throw new Error('找不到 RECIPE 標記');
    src = src.slice(0, a) + '/* RECIPE-BEGIN */\nconst FaRecipe = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaRecipe;\n})();\n' + src.slice(b);
    console.log('已更新 FaRecipe（' + core.length + ' 字元）');
}
embedRecipe();
// 擴充點（DESIGN.extension-points.md）：FaExt 核心＋內建擴充清單（renderer/src/ext/examples/*.json）一起嵌進 EXT 區塊，隨 renderer 熱更新送達
function embedExt() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/ext/ext_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const exts = ['renderer/src/ext/examples/stock_drop_cause.json'].map((f) => JSON.parse(fs.readFileSync(resolveSrc(root, f), 'utf8')));
    const a = src.indexOf('/* EXT-BEGIN */'), b = src.indexOf('/* EXT-END */');
    if (a < 0 || b < 0) throw new Error('找不到 EXT 標記');
    src = src.slice(0, a) + '/* EXT-BEGIN */\nconst FaExt = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaExt;\n})();\nconst FA_EXT_BUILTIN = ' + JSON.stringify(exts) + ';\n' + src.slice(b);
    console.log('已更新 FaExt（' + core.length + ' 字元，內建擴充 ' + exts.length + ' 個）');
}
embedExt();
// 圖形介面範本接到 AI：jsonl_core（FaGuiTplIndex）加 guitpl_ai（FaGuiTplAI）嵌進 GUITPL 區塊
function embedGuiTpl() {
    const rd = (f) => fs.readFileSync(resolveSrc(root, f), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* GUITPL-BEGIN */'), b = src.indexOf('/* GUITPL-END */');
    if (a < 0 || b < 0) throw new Error('找不到 GUITPL 標記');
    const wrap = (code) => '(function (module, self) {\n' + code + '\n}).call(null, undefined, holder);\n';
    const body = 'const FaGuiTplMods = (function () {\nconst holder = {};\n' + wrap(rd('renderer/src/guitpl/yaml_core.js')) + wrap(rd('renderer/src/guitpl/jsonl_core.js')) + wrap(rd('renderer/src/guitpl/guitpl_ai.js'))
        + 'return holder;\n})();\nconst FaGuiTplIndex = FaGuiTplMods.FaGuiTplIndex;\nconst FaGuiTplAI = FaGuiTplMods.FaGuiTplAI;\n';
    src = src.slice(0, a) + '/* GUITPL-BEGIN */\n' + body + src.slice(b);
    console.log('已更新 FaGuiTplAI');
}
embedGuiTpl();
function embedPlan() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/recipe/plan_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* PLAN-BEGIN */'), b = src.indexOf('/* PLAN-END */');
    if (a < 0 || b < 0) throw new Error('找不到 PLAN 標記');
    src = src.slice(0, a) + '/* PLAN-BEGIN */\nconst FaPlan = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaPlan;\n})();\n' + src.slice(b);
    console.log('已更新 FaPlan（' + core.length + ' 字元）');
}
embedPlan();
function embedUml() {
    for (const [file, begin, end, name, deps] of [['renderer/src/uml/uml_core.js', 'UML-BEGIN', 'UML-END', 'FaUml'], ['renderer/src/uml/glue_core.js', 'GLUE-BEGIN', 'GLUE-END', 'FaGlue'], ['renderer/src/recipe/think_stack.js', 'THINKSTACK-BEGIN', 'THINKSTACK-END', 'FaThinkStack'], ['renderer/src/uml/design_core.js', 'DESIGN-BEGIN', 'DESIGN-END', 'FaDesign'], ['renderer/src/uml/view_core.js', 'VIEW-BEGIN', 'VIEW-END', 'FaView'], ['renderer/src/recipe/grammar_core.js', 'GRAMMAR-BEGIN', 'GRAMMAR-END', 'FaGrammar'], ['renderer/src/recipe/lang_colu_core.js', 'LANGCOLU-BEGIN', 'LANGCOLU-END', 'FaLangColu'], ['renderer/src/recipe/syntax_fix_core.js', 'SYNTAXFIX-BEGIN', 'SYNTAXFIX-END', 'FaSyntaxFix'], ['renderer/src/recipe/guided_write_core.js', 'GUIDEDWRITE-BEGIN', 'GUIDEDWRITE-END', 'FaGuidedWrite'], ['renderer/src/algo/matrix_synth_core.js', 'MATRIXSYNTH-BEGIN', 'MATRIXSYNTH-END', 'FaMatrixSynth'], ['renderer/src/algo/matrix_graph_core.js', 'MATRIXGRAPH-BEGIN', 'MATRIXGRAPH-END', 'FaMatrixGraph'], ['renderer/src/algo/matrix_l0_core.js', 'MATRIXL0-BEGIN', 'MATRIXL0-END', 'FaMatrixL0'], ['renderer/src/algo/matrix_text_core.js', 'MATRIXTEXT-BEGIN', 'MATRIXTEXT-END', 'FaMatrixText'], ['renderer/src/algo/matrix_checksum_core.js', 'MATRIXCHECKSUM-BEGIN', 'MATRIXCHECKSUM-END', 'FaMatrixChecksum'], ['renderer/src/algo/matrix_bytes_core.js', 'MATRIXBYTES-BEGIN', 'MATRIXBYTES-END', 'FaMatrixBytes'], ['renderer/src/algo/matrix_regex_core.js', 'MATRIXREGEX-BEGIN', 'MATRIXREGEX-END', 'FaMatrixRegex'], ['renderer/src/algo/matrix_sketch_core.js', 'MATRIXSKETCH-BEGIN', 'MATRIXSKETCH-END', 'FaMatrixSketch'], ['renderer/src/algo/matrix_list_core.js', 'MATRIXLIST-BEGIN', 'MATRIXLIST-END', 'FaMatrixList'], ['renderer/src/algo/matrix_os_core.js', 'MATRIXOS-BEGIN', 'MATRIXOS-END', 'FaMatrixOS'], ['renderer/src/algo/matrix_spec_core.js', 'MATRIXSPEC-BEGIN', 'MATRIXSPEC-END', 'FaMatrixSpec'], ['renderer/src/algo/matrix_compose_core.js', 'MATRIXCOMPOSE-BEGIN', 'MATRIXCOMPOSE-END', 'FaMatrixCompose'], ['renderer/src/uml/step_split_core.js', 'STEPSPLIT-BEGIN', 'STEPSPLIT-END', 'FaStepSplit'], ['renderer/src/algo/matrix_edit_core.js', 'MATRIXEDIT-BEGIN', 'MATRIXEDIT-END', 'FaMatrixEdit'], ['renderer/src/behavior/ts_assets_core.js', 'TSASSETS-BEGIN', 'TSASSETS-END', 'FaTsAssets'], ['renderer/src/algo/matrix_blocks_core.js', 'MATRIXBLOCKS-BEGIN', 'MATRIXBLOCKS-END', 'FaMatrixBlocks'], ['renderer/src/harness/teacher_check_core.js', 'TEACHERCHECK-BEGIN', 'TEACHERCHECK-END', 'FaTeacherCheck'], ['renderer/src/recipe/code_loop_core.js', 'CODELOOP-BEGIN', 'CODELOOP-END', 'FaCodeLoop'], ['renderer/src/recipe/code_project_core.js', 'CODEPROJECT-BEGIN', 'CODEPROJECT-END', 'FaCodeProject'], ['renderer/src/recipe/code_edit_core.js', 'CODEEDIT-BEGIN', 'CODEEDIT-END', 'FaCodeEdit'], ['renderer/src/recipe/code_agent_core.js', 'CODEAGENT-BEGIN', 'CODEAGENT-END', 'FaCodeAgent'], ['renderer/src/recipe/code_optimize_core.js', 'CODEOPT-BEGIN', 'CODEOPT-END', 'FaCodeOptimize'], ['renderer/src/uml/py_code2uml_core.js', 'PYCODE2UML-BEGIN', 'PYCODE2UML-END', 'FaPyCode2Uml'], ['renderer/src/uml/py_blocks_lib_core.js', 'PYBLOCKSLIB-BEGIN', 'PYBLOCKSLIB-END', 'FaPyBlocksLib'], ['renderer/src/uml/py_blocks_core.js', 'PYBLOCKS-BEGIN', 'PYBLOCKS-END', 'FaPyBlocks'], ['renderer/src/uml/py_blocks_rules_core.js', 'PYBLOCKSRULES-BEGIN', 'PYBLOCKSRULES-END', 'FaPyBlocksRules'], ['renderer/src/uml/py_body_core.js', 'PYBODY-BEGIN', 'PYBODY-END', 'FaPyBody'], ['renderer/src/uml/py_cnl_choose_core.js', 'PYCNLCHOOSE-BEGIN', 'PYCNLCHOOSE-END', 'FaPyCnlChoose'], ['renderer/src/uml/algo_intent_core.js', 'ALGOINTENT-BEGIN', 'ALGOINTENT-END', 'FaAlgoIntent'], ['renderer/src/uml/py_lessons_core.js', 'PYLESSONS-BEGIN', 'PYLESSONS-END', 'FaPyLessons'], ['renderer/src/uml/py_lessons_builtin.js', 'PYLESSONSBUILTIN-BEGIN', 'PYLESSONSBUILTIN-END', 'FaPyLessonsBuiltin'], ['renderer/src/uml/py_paradigms_core.js', 'PYPARADIGMS-BEGIN', 'PYPARADIGMS-END', 'FaPyParadigms'], ['renderer/src/uml/domain_registry_core.js', 'DOMAINREG-BEGIN', 'DOMAINREG-END', 'FaDomains'], ['renderer/src/uml/domain_dsp_core.js', 'DOMAINDSP-BEGIN', 'DOMAINDSP-END', 'FaDomainDsp'], ['renderer/src/uml/domain_algo2_core.js', 'DOMAINALGO2-BEGIN', 'DOMAINALGO2-END', 'FaDomainAlgo2'], ['renderer/src/uml/domain_os_core.js', 'DOMAINOS-BEGIN', 'DOMAINOS-END', 'FaDomainOs'], ['renderer/src/uml/domain_ds_core.js', 'DOMAINDS-BEGIN', 'DOMAINDS-END', 'FaDomainDs'], ['renderer/src/uml/domain_linuxtext_core.js', 'DOMAINLT-BEGIN', 'DOMAINLT-END', 'FaDomainLinuxText'], ['renderer/src/uml/domain_sync_core.js', 'DOMAINSY-BEGIN', 'DOMAINSY-END', 'FaDomainSync'], ['renderer/src/uml/domain_graph2_core.js', 'DOMAING2-BEGIN', 'DOMAING2-END', 'FaDomainGraph2'], ['renderer/src/uml/domain_twofile_core.js', 'DOMAINTF-BEGIN', 'DOMAINTF-END', 'FaDomainTwofile'], ['renderer/src/uml/domain_fs_core.js', 'DOMAINFS-BEGIN', 'DOMAINFS-END', 'FaDomainFs'], ['renderer/src/uml/domain_linuxsem_core.js', 'DOMAINLS-BEGIN', 'DOMAINLS-END', 'FaDomainLinuxsem'], ['renderer/src/uml/domain_linuxfmt_core.js', 'DOMAINLF-BEGIN', 'DOMAINLF-END', 'FaDomainLinuxfmt'], ['renderer/src/uml/domain_linuxreal_core.js', 'DOMAINLR-BEGIN', 'DOMAINLR-END', 'FaDomainLinuxreal'], ['renderer/src/uml/domain_lzma_core.js', 'DOMAINLZ-BEGIN', 'DOMAINLZ-END', 'FaDomainLzma'], ['renderer/src/uml/domain_binfmt_core.js', 'DOMAINBF-BEGIN', 'DOMAINBF-END', 'FaDomainBinfmt'], ['renderer/src/uml/domain_graph3_core.js', 'DOMAING3-BEGIN', 'DOMAING3-END', 'FaDomainGraph3'], ['renderer/src/uml/domain_sync2_core.js', 'DOMAINSY2-BEGIN', 'DOMAINSY2-END', 'FaDomainSync2'], ['renderer/src/uml/py_uml_pipeline_core.js', 'PYUMLPIPELINE-BEGIN', 'PYUMLPIPELINE-END', 'FaPyUmlPipeline'], ['renderer/src/recipe/code_slash_core.js', 'CODESLASH-BEGIN', 'CODESLASH-END', 'FaCodeSlash'], ['renderer/src/recipe/offline_stack_core.js', 'OFFLINESTACK-BEGIN', 'OFFLINESTACK-END', 'FaOfflineStack'], ['renderer/src/algo/matrix_hybrid_core.js', 'MATRIXHYBRID-BEGIN', 'MATRIXHYBRID-END', 'FaMatrixHybrid'], ['renderer/src/algo/matrix_teach_queue_core.js', 'MATRIXTEACHQUEUE-BEGIN', 'MATRIXTEACHQUEUE-END', 'FaMatrixTeachQueue', ['FaMatrixSpec']], ['renderer/src/uml/domain_fieldcount_core.js', 'DOMAINFIELDCOUNT-BEGIN', 'DOMAINFIELDCOUNT-END', 'FaDomainFieldCount'], ['renderer/src/uml/domain_avbits_core.js', 'DOMAINAVBITS-BEGIN', 'DOMAINAVBITS-END', 'FaDomainAvbits'], ['renderer/src/uml/domain_bmpx_core.js', 'DOMAINBMPX-BEGIN', 'DOMAINBMPX-END', 'FaDomainBmpx'], ['renderer/src/uml/domain_gif_core.js', 'DOMAINGIF-BEGIN', 'DOMAINGIF-END', 'FaDomainGif'], ['renderer/src/uml/domain_inflate_core.js', 'DOMAININFLATE-BEGIN', 'DOMAININFLATE-END', 'FaDomainInflate'], ['renderer/src/uml/domain_jpeg_core.js', 'DOMAINJPEG-BEGIN', 'DOMAINJPEG-END', 'FaDomainJpeg'], ['renderer/src/uml/domain_par_core.js', 'DOMAINPAR-BEGIN', 'DOMAINPAR-END', 'FaDomainPar'], ['renderer/src/uml/domain_par2_core.js', 'DOMAINPAR2-BEGIN', 'DOMAINPAR2-END', 'FaDomainPar2'], ['renderer/src/uml/domain_par3_core.js', 'DOMAINPAR3-BEGIN', 'DOMAINPAR3-END', 'FaDomainPar3'], ['renderer/src/uml/domain_pcx_core.js', 'DOMAINPCX-BEGIN', 'DOMAINPCX-END', 'FaDomainPcx'], ['renderer/src/uml/domain_png_core.js', 'DOMAINPNG-BEGIN', 'DOMAINPNG-END', 'FaDomainPng'], ['renderer/src/uml/domain_tarx_core.js', 'DOMAINTARX-BEGIN', 'DOMAINTARX-END', 'FaDomainTarx'], ['renderer/src/uml/domain_avaudio_core.js', 'DOMAINAVAUDIO-BEGIN', 'DOMAINAVAUDIO-END', 'FaDomainAvaudio'], ['renderer/src/uml/domain_avimage_core.js', 'DOMAINAVIMAGE-BEGIN', 'DOMAINAVIMAGE-END', 'FaDomainAvimage'], ['renderer/src/uml/domain_h264cabac_core.js', 'DOMAINH264CABAC-BEGIN', 'DOMAINH264CABAC-END', 'FaDomainH264cabac'], ['renderer/src/uml/domain_h264dec_core.js', 'DOMAINH264DEC-BEGIN', 'DOMAINH264DEC-END', 'FaDomainH264dec'], ['renderer/src/uml/domain_h264motion_core.js', 'DOMAINH264MOTION-BEGIN', 'DOMAINH264MOTION-END', 'FaDomainH264motion'], ['renderer/src/uml/domain_h264pb_core.js', 'DOMAINH264PB-BEGIN', 'DOMAINH264PB-END', 'FaDomainH264pb']]) {
        const core = fs.readFileSync(resolveSrc(root, file), 'utf8').replace(/\r\n/g, '\n');
        const a = src.indexOf('/* ' + begin + ' */'), b = src.indexOf('/* ' + end + ' */');
        if (a < 0 || b < 0) throw new Error('找不到 ' + begin + ' 標記');
        src = src.slice(0, a) + '/* ' + begin + ' */\nconst ' + name + ' = (function () {\nconst holder = {};\n' + (deps || []).map((d) => 'holder.' + d + ' = ' + d + ';\n').join('') + '(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
        console.log('已更新 ' + name + '（' + core.length + ' 字元）');
    }
}
embedUml();
(function embedIr() { // 跨語言中間語言＋區塊橋＋行為卡：十一個模組共用同一個 holder（彼此用 root.FaIr… 互相找），整包放進 FaIrBundle
    const files = ['ir_core', 'json_struct_core', 'ir_ops_core', 'ir_prep_core', 'ir_in_python_core', 'ir_in_brace_core', 'ir_in_typed_core', 'ir_in_ruby_core', 'ir_in_perl_core', 'ir_out_js_core', 'ir_out_java_core', 'ir_out_c_core', 'ir_out_python_core', 'ir_out_typed_core', 'ir_out_cpp_core', 'ir_out_cs_core', 'ir_out_dyn_core', 'ir_out_perl_core', 'ir_out_ruby_core', 'ir_design_core', 'ir_behavior_core', 'ir_blocks_core'];
    const a = src.indexOf('/* IR-BEGIN */'), b = src.indexOf('/* IR-END */');
    if (a < 0 || b < 0) { console.log('略過 FaIrBundle：floating-assistant.js 還沒有 IR 標記'); return; }
    let body = ''; let total = 0;
    for (const f of files) { const core = fs.readFileSync(resolveSrc(root, 'renderer/src/ir', f + '.js'), 'utf8').replace(/\r\n/g, '\n'); total += core.length; body += '(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\n'; }
    src = src.slice(0, a) + '/* IR-BEGIN */\nconst FaIrBundle = (function () {\nconst holder = {};\n' + body + 'return holder;\n})();\n' + src.slice(b);
    console.log('已更新 FaIrBundle（' + files.length + ' 個模組、' + total + ' 字元）');
})();
(function embedCodePatch() { // merge diff patcher（獨立一段，不和 embedUml 的長清單混在一起）
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/recipe/code_patch_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* CODEPATCH-BEGIN */'), b = src.indexOf('/* CODEPATCH-END */');
    if (a < 0 || b < 0) { console.log('略過 FaCodePatch：floating-assistant.js 還沒有 CODEPATCH 標記'); return; }
    src = src.slice(0, a) + '/* CODEPATCH-BEGIN */\nconst FaCodePatch = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaCodePatch;\n})();\n' + src.slice(b);
    console.log('已更新 FaCodePatch（' + core.length + ' 字元）');
})();
(function embedMerge3() { // 三方合併（merge3_core 的 FaMerge3 ＋ 接線 merge3_wire_core 的 FaMergeWire；同一個 holder，wire 讀得到 FaMerge3）
    const core3 = fs.readFileSync(resolveSrc(root, 'renderer/src/harness/merge3_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const port = fs.readFileSync(resolveSrc(root, 'renderer/src/harness/port_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const wire = fs.readFileSync(resolveSrc(root, 'renderer/src/harness/merge3_wire_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const codetpl = fs.readFileSync(resolveSrc(root, 'renderer/src/harness/codetpl_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* MERGE3-BEGIN */'), b = src.indexOf('/* MERGE3-END */');
    if (a < 0 || b < 0) { console.log('略過 FaMergeWire：floating-assistant.js 還沒有 MERGE3 標記'); return; }
    // 同一個 holder：merge3_core 設 FaMerge3、port_core 設 FaPort，wire 從 holder 讀
    src = src.slice(0, a) + '/* MERGE3-BEGIN */\nconst FaMergeBundle = (function () {\nconst holder = {};\n(function (module, self) {\n' + core3 + '\n}).call(null, undefined, holder);\n(function (module, self) {\n' + port + '\n}).call(null, undefined, holder);\n(function (module, self) {\n' + wire + '\n}).call(null, undefined, holder);\n(function (module, self) {\n' + codetpl + '\n}).call(null, undefined, holder);\nreturn holder;\n})();\nconst FaMergeWire = FaMergeBundle.FaMergeWire;\nconst FaCodeTpl = FaMergeBundle.FaCodeTpl;\n' + src.slice(b);
    console.log('已更新 FaMergeWire／FaCodeTpl（' + (core3.length + port.length + wire.length + codetpl.length) + ' 字元）');
})();
embed('renderer/src/uml/uml-viewer.template.html', 'UMLVIEW-BEGIN', 'UMLVIEW-END', 'FA_UMLVIEW_HTML');
function embedCard() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/card/card_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* CARD-BEGIN */'), b = src.indexOf('/* CARD-END */');
    if (a < 0 || b < 0) throw new Error('找不到 CARD 標記');
    src = src.slice(0, a) + '/* CARD-BEGIN */\nconst FaCard = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaCard;\n})();\n' + src.slice(b);
    console.log('已更新 FaCard（' + core.length + ' 字元）');
}
embedCard();
function embedLog() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/logmine/log_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* LOG-BEGIN */'), b = src.indexOf('/* LOG-END */');
    if (a < 0 || b < 0) throw new Error('找不到 LOG 標記');
    src = src.slice(0, a) + '/* LOG-BEGIN */\nconst FaLog = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaLog;\n})();\n' + src.slice(b);
    console.log('已更新 FaLog（' + core.length + ' 字元）');
}
embedLog();
function embedCfg() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/logmine/cfg_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* CFG-BEGIN */'), b = src.indexOf('/* CFG-END */');
    if (a < 0 || b < 0) throw new Error('找不到 CFG 標記');
    src = src.slice(0, a) + '/* CFG-BEGIN */\nconst FaCfg = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaCfg;\n})();\n' + src.slice(b);
    console.log('已更新 FaCfg（' + core.length + ' 字元）');
}
embedCfg();
function embedGram() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/logmine/gram_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* GRAM-BEGIN */'), b = src.indexOf('/* GRAM-END */');
    if (a < 0 || b < 0) throw new Error('找不到 GRAM 標記');
    src = src.slice(0, a) + '/* GRAM-BEGIN */\nconst FaGram = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaGram;\n})();\n' + src.slice(b);
    console.log('已更新 FaGram（' + core.length + ' 字元）');
}
embedGram();
function embedLrCfgl() {
    for (const [file, begin, end, name] of [['renderer/src/agent/dispatch_auth.js', 'DISPATCHAUTH-BEGIN', 'DISPATCHAUTH-END', 'FaDispatchAuth'], ['renderer/src/knowledge/knowledge_crosslingual.js', 'KICROSS-BEGIN', 'KICROSS-END', 'FaKiCross'], ['renderer/src/catalog/catalog_core.js', 'CATALOG-BEGIN', 'CATALOG-END', 'FaCatalog'], ['renderer/src/winewasm/wine-native/web/state_ui.js', 'WINESTATE-BEGIN', 'WINESTATE-END', 'FaWineState'], ['renderer/src/winewasm/wine-native/web/record_ui.js', 'WINEREC-BEGIN', 'WINEREC-END', 'FaWineRecord'], ['renderer/src/catalog/matrix_core.js', 'CATMX-BEGIN', 'CATMX-END', 'FaCatalogMatrix'], ['renderer/src/catalog/probe_core.js', 'CATPROBE-BEGIN', 'CATPROBE-END', 'FaCatalogProbe'], ['renderer/src/catalog/onboard_core.js', 'CATONB-BEGIN', 'CATONB-END', 'FaCatalogOnboard'], ['renderer/src/catalog/select_core.js', 'CATSEL-BEGIN', 'CATSEL-END', 'FaCatalogSelect'], ['renderer/src/catalog/ir_core.js', 'CATIR-BEGIN', 'CATIR-END', 'FaCatalogIR'], ['renderer/src/catalog/shape_core.js', 'CATSHAPE-BEGIN', 'CATSHAPE-END', 'FaCatalogShape'], ['renderer/src/catalog/embed_core.js', 'CATEMBED-BEGIN', 'CATEMBED-END', 'FaCatalogEmbed'], ['renderer/src/catalog/bind_core.js', 'CATBIND-BEGIN', 'CATBIND-END', 'FaCatalogBind'], ['renderer/src/catalog/extract_js.js', 'CATEXTJS-BEGIN', 'CATEXTJS-END', 'FaCatalogExtractJs'], ['renderer/src/catalog/card_core.js', 'CATCARD-BEGIN', 'CATCARD-END', 'FaCatalogCard'], ['renderer/src/catalog/discover_core.js', 'CATDISC-BEGIN', 'CATDISC-END', 'FaCatalogDiscover'], ['renderer/src/catalog/feedback_core.js', 'CATFB-BEGIN', 'CATFB-END', 'FaCatalogFeedback'], ['renderer/src/archive/archive_core.js', 'ARCHIVE-BEGIN', 'ARCHIVE-END', 'FaArchive'], ['renderer/src/mcp/mcp_core.js', 'MCP-BEGIN', 'MCP-END', 'FaMcp'], ['renderer/src/catalog/branch_core.js', 'CATBR-BEGIN', 'CATBR-END', 'FaCatalogBranch'], ['renderer/src/tools/translate_core.js', 'TRANS-BEGIN', 'TRANS-END', 'FaTranslate'], ['renderer/src/tools/tts_intent.js', 'TTSI-BEGIN', 'TTSI-END', 'FaTtsIntent'], ['renderer/src/tools/cap_reflect.js', 'CAPR-BEGIN', 'CAPR-END', 'FaCapReflect'], ['renderer/src/tools/compact_index.js', 'COMPACTIX-BEGIN', 'COMPACTIX-END', 'FaCompactIndex'], ['renderer/src/worksheet/worksheet_core.js', 'WKS-BEGIN', 'WKS-END', 'FaWorksheet'], ['renderer/src/worksheet/worksheet_ui.js', 'WKSUI-BEGIN', 'WKSUI-END', 'FaWorksheetUI'], ['renderer/src/tools/agent_model_core.js', 'AGM-BEGIN', 'AGM-END', 'FaAgentModel'], ['renderer/src/tools/article_outline.js', 'ARTOUT-BEGIN', 'ARTOUT-END', 'FaArticleOutline'], ['renderer/src/ui/win_shell.js', 'WIN-BEGIN', 'WIN-END', 'FaWin'], ['renderer/src/yamlkind/yamlkind_core.js', 'YK-BEGIN', 'YK-END', 'FaYamlKind'], ['renderer/src/yamlkind/yamlkind_core.js', 'YK-BEGIN', 'YK-END', 'FaYamlKind'], ['renderer/src/knowledge/knowledge_core.js', 'KNOW-BEGIN', 'KNOW-END', 'FaKnowledge'], ['renderer/src/knowledge/knowledge_store.js', 'KSTORE-BEGIN', 'KSTORE-END', 'FaKnowledgeStore'], ['renderer/src/knowledge/knowledge_ui.js', 'KUI-BEGIN', 'KUI-END', 'FaKnowledgeUI'], ['renderer/src/musiclib/musiclib_core.js', 'MLCORE-BEGIN', 'MLCORE-END', 'FaMusicLib'], ['renderer/src/musiclib/musiclib_md5.js', 'MLMD5-BEGIN', 'MLMD5-END', 'FaMd5'], ['renderer/src/musiclib/musiclib_melody.js', 'MLMEL-BEGIN', 'MLMEL-END', 'FaMusicLibMelody'], ['renderer/src/musiclib/musiclib_fingerprint.js', 'MLFP-BEGIN', 'MLFP-END', 'FaMusicLibFP'], ['renderer/src/musiclib/musiclib_audio.js', 'MLAUD-BEGIN', 'MLAUD-END', 'FaMusicLibAudio'], ['renderer/src/musiclib/musiclib_extract_rix.js', 'MLRIX-BEGIN', 'MLRIX-END', 'FaMusicLibRix'], ['renderer/src/musiclib/musiclib_opl2.js', 'MLOPL2-BEGIN', 'MLOPL2-END', 'FaOpl2'], ['renderer/src/musiclib/musiclib_chipplayer.js', 'MLCHIP-BEGIN', 'MLCHIP-END', 'FaChipPlayer'], ['renderer/src/musiclib/musiclib_chip_rix.js', 'MLCHIPRIX-BEGIN', 'MLCHIPRIX-END', 'FaChipRix'], ['renderer/src/musiclib/musiclib_chipplayer_ui.js', 'MLCHIPUI-BEGIN', 'MLCHIPUI-END', 'FaChipPlayerUI'],['renderer/src/musiclib/musiclib_extract_swf.js', 'MLSWF-BEGIN', 'MLSWF-END', 'FaMusicLibSwf'], ['renderer/src/musiclib/musiclib_extract_nes.js', 'MLNES-BEGIN', 'MLNES-END', 'FaMusicLibNes'], ['renderer/vendor/jsnes/jsnes.umd.cjs', 'JSNES-BEGIN', 'JSNES-END', 'FaJsnes'], ['renderer/src/musiclib/musiclib_nes_mappers.js', 'MLNESMAP-BEGIN', 'MLNESMAP-END', 'FaMusicLibNesMappers'], ['renderer/src/musiclib/musiclib_ui.js', 'MLUI-BEGIN', 'MLUI-END', 'FaMusicLibUI'], ['renderer/src/musiclib/musiclib_play.js', 'MLPLAY-BEGIN', 'MLPLAY-END', 'FaMediaPlay'],['renderer/src/musiclib/musiclib_chip_nsf.js', 'MLCHIPNSF-BEGIN', 'MLCHIPNSF-END', 'FaChipNsf'], ['renderer/src/musiclib/musiclib_pce_cpu.js', 'MLPCECPU-BEGIN', 'MLPCECPU-END', 'FaMusicLibPceCpu'], ['renderer/src/musiclib/musiclib_extract_pce.js', 'MLPCE-BEGIN', 'MLPCE-END', 'FaMusicLibPce'], ['renderer/src/musiclib/musiclib_youtube.js', 'MLYT-BEGIN', 'MLYT-END', 'FaMusicLibYoutube'], ['renderer/src/musiclib/musiclib_extract_sfc.js', 'MLSFC-BEGIN', 'MLSFC-END', 'FaMusicLibSfc'], ['renderer/src/musiclib/musiclib_spc_core.js', 'SPCCORE-BEGIN', 'SPCCORE-END', 'FaMusicLibSpcCore'], ['renderer/src/musiclib/musiclib_chip_spc.js', 'MLCHIPSPC-BEGIN', 'MLCHIPSPC-END', 'FaChipSpc'], ['renderer/src/musiclib/musiclib_snes_cpu.js', 'MLSNESCPU-BEGIN', 'MLSNESCPU-END', 'FaMusicLibSnesCpu'], ['renderer/src/musiclib/musiclib_snes_bus.js', 'MLSNESBUS-BEGIN', 'MLSNESBUS-END', 'FaMusicLibSnesBus'], ['renderer/src/imagegen/nvidia_image.js', 'NVIMG-BEGIN', 'NVIMG-END', 'FaNvidiaImage'], ['renderer/src/imagegen/local_sd.js', 'LOCALSD-BEGIN', 'LOCALSD-END', 'FaLocalSd'], ['renderer/src/imagegen/sd_turbo_core.js', 'SDTURBO-BEGIN', 'SDTURBO-END', 'FaSdTurbo'], ['renderer/src/imagegen/image_route.js', 'IMGROUTE-BEGIN', 'IMGROUTE-END', 'FaImageRoute'], ['renderer/src/imagegen/scene_catalog.js', 'SCENECAT-BEGIN', 'SCENECAT-END', 'FaSceneCatalog'], ['renderer/src/imagegen/image_plan.js', 'IMGPLAN-BEGIN', 'IMGPLAN-END', 'FaImagePlan'], ['renderer/src/deck/deck_topic.js', 'DECKTOPIC-BEGIN', 'DECKTOPIC-END', 'FaDeckTopic'], ['renderer/src/docgen/docgen_core.js', 'DOCGEN-BEGIN', 'DOCGEN-END', 'FaDocgen'], ['renderer/src/docgen/docgen_render.js', 'DOCREND-BEGIN', 'DOCREND-END', 'FaDocRender'], ['renderer/src/docgen/docgen_vector.js', 'DOCVEC-BEGIN', 'DOCVEC-END', 'FaDocVector'], ['renderer/src/docgen/docgen_office.js', 'DOCOFFICE-BEGIN', 'DOCOFFICE-END', 'FaDocOffice'], ['renderer/src/imagegen/nvidia_image.js', 'NVIMG-BEGIN', 'NVIMG-END', 'FaNvidiaImage'], ['renderer/src/webedit/webedit_core.js', 'WEB-BEGIN', 'WEB-END', 'FaWebEdit'], ['renderer/src/webedit/webedit_ui.js', 'WEBUI-BEGIN', 'WEBUI-END', 'FaWebEditUI'], ['renderer/src/uml/uml_bench_core.js', 'UMLB-BEGIN', 'UMLB-END', 'FaUmlBench'], ['renderer/src/uml/uml_edit_core.js', 'UMLE-BEGIN', 'UMLE-END', 'FaUmlEdit'], ['renderer/src/catalog/route_core.js', 'ROUTE-BEGIN', 'ROUTE-END', 'FaRoute'], ['renderer/src/recipe/skill_compile_core.js', 'SKILLC-BEGIN', 'SKILLC-END', 'FaSkillC'], ['renderer/src/uml/user_intent_core.js', 'UINTENT-BEGIN', 'UINTENT-END', 'FaUserIntent'], ['renderer/src/browser/bcplan_core.js', 'BCPLAN-BEGIN', 'BCPLAN-END', 'FaBcPlan'], ['renderer/src/dataview/dataquery_core.js', 'DQ-BEGIN', 'DQ-END', 'FaDataQuery'], ['renderer/src/uml/llvm_core.js', 'LLVM-BEGIN', 'LLVM-END', 'FaLlvm'], ['renderer/src/uml/llvm_host.js', 'LLVMHOST-BEGIN', 'LLVMHOST-END', 'FaLlvmHost'], ['renderer/src/catalog/reflect_core.js', 'CATREF-BEGIN', 'CATREF-END', 'FaCatalogReflect'], ['renderer/src/catalog/relu_core.js', 'CATRELU-BEGIN', 'CATRELU-END', 'FaCatalogRelu'], ['renderer/src/catalog/colu_bench_core.js', 'COLUB-BEGIN', 'COLUB-END', 'FaColuBench'], ['renderer/src/catalog/rank_train.js', 'CATRT-BEGIN', 'CATRT-END', 'FaCatalogRankTrain'], ['renderer/src/dataview/data_core.js', 'DATACORE-BEGIN', 'DATACORE-END', 'FaDataCore'], ['renderer/src/dataview/data_ui.js', 'DATAUI-BEGIN', 'DATAUI-END', 'FaDataView'], ['renderer/src/logmine/lr_core.js', 'LR-BEGIN', 'LR-END', 'FaLR'], ['renderer/src/logmine/cfglearn_core.js', 'CFGL-BEGIN', 'CFGL-END', 'FaCfgLearn'], ['renderer/src/logmine/boundary_core.js', 'BOUND-BEGIN', 'BOUND-END', 'FaBound'], ['renderer/src/logmine/mix_core.js', 'MIX-BEGIN', 'MIX-END', 'FaMix'], ['renderer/src/logmine/nlu_core.js', 'NLU-BEGIN', 'NLU-END', 'FaNlu'], ['renderer/src/logmine/intent_core.js', 'INTENT-BEGIN', 'INTENT-END', 'FaIntent'], ['renderer/src/sql/sql_split.js', 'SQLSPLIT-BEGIN', 'SQLSPLIT-END', 'FaSqlSplit'], ['renderer/src/sql/shell_core.js', 'SQLSH-BEGIN', 'SQLSH-END', 'FaSqliteShell'], ['renderer/src/sql/browser_core.js', 'SQLBC-BEGIN', 'SQLBC-END', 'FaSqliteBrowserCore'], ['renderer/src/sql/browser_ui.js', 'SQLBU-BEGIN', 'SQLBU-END', 'FaSqliteBrowser'], ['renderer/src/ci/ci_core.js', 'CI-BEGIN', 'CI-END', 'FaCi'], ['renderer/src/imgproc/imgproc_core.js', 'IMGPROC-BEGIN', 'IMGPROC-END', 'FaImgProc'], ['renderer/src/docmerge/docmerge_core.js', 'DOCMERGE-BEGIN', 'DOCMERGE-END', 'FaDocMerge'], ['renderer/src/tools/tool_budget_core.js', 'TOOLBUDGET-BEGIN', 'TOOLBUDGET-END', 'FaToolBudget'], ['renderer/src/tools/tool_args_core.js', 'TOOLARGS-BEGIN', 'TOOLARGS-END', 'FaToolArgs'], ['renderer/src/tools/fap_overview_core.js', 'FAPOVERVIEW-BEGIN', 'FAPOVERVIEW-END', 'FaFapOverview'], ['renderer/src/ci/pipeline_core.js', 'PIPELINE-BEGIN', 'PIPELINE-END', 'FaPipeline'], ['renderer/src/explain/code_explain.js', 'EXPLAIN-BEGIN', 'EXPLAIN-END', 'FaExplain'], ['renderer/src/sql/index_core.js', 'SQLIX-BEGIN', 'SQLIX-END', 'FaIdxSql'], ['renderer/src/sql/wasm_engine.js', 'SQLWE-BEGIN', 'SQLWE-END', 'FaWasmEngine'], ['renderer/src/terminal/fapfs_core.js', 'FAPFS-BEGIN', 'FAPFS-END', 'FaFapFs'], ['renderer/src/terminal/fapfs_transport.js', 'FAPT-BEGIN', 'FAPT-END', 'FaFapFsTransport'], ['renderer/src/terminal/private_fs.js', 'PRIVFS-BEGIN', 'PRIVFS-END', 'FaPrivFs'], ['renderer/src/offline/intent_gate.js', 'OTGATE-BEGIN', 'OTGATE-END', 'FaIntentGate'], ['renderer/src/offline/dialogue_act.js', 'DIALOGUE-BEGIN', 'DIALOGUE-END', 'FaDialogueAct'],['renderer/src/media/yt_net_core.js', 'YTNET-BEGIN', 'YTNET-END', 'FaYtNet']]) {
        const core = fs.readFileSync(resolveSrc(root, file), 'utf8').replace(/\r\n/g, '\n');
        const a = src.indexOf('/* ' + begin + ' */'), b = src.indexOf('/* ' + end + ' */');
        if (a < 0 || b < 0) throw new Error('找不到 ' + begin + ' 標記');
        src = src.slice(0, a) + '/* ' + begin + ' */\nconst ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
        console.log('已更新 ' + name + '（' + core.length + ' 字元）');
    }
}
// 匯出頁要自帶的原始碼文字（頁面是獨立檔案，拿不到 const FaBeh2 = (function(){…})() 的原文）：FaBeh2 引擎（語法樹行為分析）與 FaExplain
function embedExportSrc() {
    const rd = (f) => fs.readFileSync(resolveSrc(root, f), 'utf8').replace(/\r\n/g, '\n');
    const beh = ['engine_1_core.js', 'engine_2_scan.js', 'engine_3_narrative.js', 'engine_4_analyze.js', 'engine_5_api.js'].map((f) => rd('renderer/src/behavior/' + f)).join('\n');
    const out = { explain: rd('renderer/src/explain/code_explain.js'), beh2: "'use strict';\n" + beh, wasm_engine: rd('renderer/src/sql/wasm_engine.js') };
    const a = src.indexOf('/* EXPSRC-BEGIN */'), b = src.indexOf('/* EXPSRC-END */'); if (a < 0 || b < 0) throw new Error('找不到 EXPSRC 標記');
    src = src.slice(0, a) + '/* EXPSRC-BEGIN */\nconst FA_EXPORT_SRC = ' + lit(out) + ';\n' + src.slice(b);
    console.log('已更新 FA_EXPORT_SRC（explain ' + out.explain.length + '、beh2 ' + out.beh2.length + ' 字元）');
}
embedFapWorker(); // 先把 worker 程式內嵌進傳輸檔，才會連同傳輸檔內嵌進 floating-assistant.js
embedWasmWorker(); // 網頁版 SQLite 引擎的 worker 程式內嵌進 wasm_engine.js
embedExportSrc();
// KIR（DESIGN.webgpu-cuda.md §13 階段 4、7）＋ OpenCL 載入器與驅動（DESIGN.pyopencl.md §10：cl_icd.js、clc_js.js、cl_host_ops.js、cl_host_page.js，掛 FaClIcd、FaClc、FaClHostOps、FaClHostPage；clc_wgsl.js、wgsl_drv.js＝OpenCL C 直接編成 WGSL，FaClcWgsl、FaWgslDriver）：kir.js、kir_gen.js、kir_webgl2.js、kir_webgpu.js、cl_front.js、kir_host_hooks.js 串成一段 UMD 原始碼（同一個 holder 掛 FaKir、FaKirGen、FaKirWebGL2、FaClFront）。
// 執行時 new Function('module', 'require', 'self', FA_KIR_SRC)(undefined, undefined, holder)。順序有依賴：kir 在前、kir_gen 與 kir_webgl2 依序、cl_front 最後。
function embedKir() {
    const rd = (f) => fs.readFileSync(resolveSrc(root, f), 'utf8').replace(/\r\n/g, '\n');
    const code = ['kir.js', 'kir_gen.js', 'kir_webgl2.js', 'kir_webgpu.js', 'cl_front.js', 'kir_host_hooks.js', 'cl_cache.js', 'cl_icd.js', 'clc_js.js', 'spv_tables.js', 'spv_js.js', 'clc_spv.js', 'spv_wasm.js', 'spv_kir.js', 'clc_wgsl.js', 'wgsl_drv.js', 'cl_host_ops.js', 'cl_host_page.js'].map((f) => rd('renderer/src/gpu/' + f)).concat([rd('renderer/src/uml/llvm_cl_icd.js')]).join('\n;\n');   // 最後一個是 uml/llvm_cl_icd.js（FaLlvmClIcd：.ll 的 cl* 匯入接載入器）
    const a = src.indexOf('/* KIR-BEGIN */'), b = src.indexOf('/* KIR-END */'); if (a < 0 || b < 0) throw new Error('找不到 KIR 標記');
    src = src.slice(0, a) + '/* KIR-BEGIN */\nconst FA_KIR_SRC = ' + lit(code) + ';\n' + src.slice(b);
    console.log('已更新 FA_KIR_SRC（' + code.length + ' 字元）');
}
embedKir();
embedLrCfgl();
// Python 備援 handler 的純函式核心（renderer/src/pyfallback/pyfallback_core.js，UMD）：模板、參數驗證、建立腳本、解析 blocks。設計見 docs/DESIGN.python-fallback-handler.md。
// 寫法同 FaRoute／FaGram：IIFE＋holder，結果成為 const FaPyFallback。
(function embedPyFallback() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/pyfallback/pyfallback_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* PYFB-BEGIN */'), b = src.indexOf('/* PYFB-END */');
    if (a < 0 || b < 0) throw new Error('找不到 PYFB 標記');
    src = src.slice(0, a) + '/* PYFB-BEGIN */\nconst FaPyFallback = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaPyFallback;\n})();\n' + src.slice(b);
    console.log('已更新 FaPyFallback（' + core.length + ' 字元）');
})();
// 專案接手核心（renderer/src/tools/project_handoff_core.js，UMD）：瀏覽器端沒有 require，規則表 review_rules.json 先放進 holder.FaReviewRules 再執行核心。
// 2026-12-04 接手專案：交接檔探索、待辦對帳、設計索引、完整性與靜態分析純函式。
function embedProjHandoff() {
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/tools/project_handoff_core.js'), 'utf8').replace(/\r\n/g, '\n');
    const rules = fs.readFileSync(resolveSrc(root, 'renderer/src/tools/review_rules.json'), 'utf8').replace(/\r\n/g, '\n').trim();
    JSON.parse(rules); // 規則表不是合法 JSON 就讓建置失敗
    const a = src.indexOf('/* PROJHANDOFF-BEGIN */'), b = src.indexOf('/* PROJHANDOFF-END */');
    if (a < 0 || b < 0) throw new Error('找不到 PROJHANDOFF 標記');
    src = src.slice(0, a) + '/* PROJHANDOFF-BEGIN */\nconst FaProjectHandoff = (function () {\nconst holder = {};\nholder.FaReviewRules = ' + rules + ';\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.FaProjectHandoff;\n})();\n' + src.slice(b);
    console.log('已更新 FaProjectHandoff（' + core.length + ' 字元，規則 ' + rules.length + ' 字元）');
}
embedProjHandoff();
// Knowledge Inventory 的 app 轉接層：原文放進去（定義 const FaKnowledgeHost）
function embedKnowledgeHost() {
    const host = fs.readFileSync(resolveSrc(root, 'renderer/src/knowledge/knowledge_host.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* KIHOST-BEGIN */'), b = src.indexOf('/* KIHOST-END */'); if (a < 0 || b < 0) throw new Error('找不到 KIHOST 標記');
    src = src.slice(0, a) + '/* KIHOST-BEGIN */\n' + host + '\n' + src.slice(b);
    console.log('已更新 FaKnowledgeHost（' + host.length + ' 字元）');
}
embedKnowledgeHost();
// 音樂庫的 app 轉接層（renderer/src/musiclib/musiclib_host.js，原文放進去；定義 const FaMusicLibHost，依賴先嵌入的 FaMusicLib、FaMusicLibUI）
function embedMusicLibHost() {
    const host = fs.readFileSync(resolveSrc(root, 'renderer/src/musiclib/musiclib_host.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* MLHOST-BEGIN */'), b = src.indexOf('/* MLHOST-END */'); if (a < 0 || b < 0) throw new Error('找不到 MLHOST 標記');
    src = src.slice(0, a) + '/* MLHOST-BEGIN */\n' + host + '\n' + src.slice(b);
    console.log('已更新 FaMusicLibHost（' + host.length + ' 字元）');
}
embedMusicLibHost();
// LZMA1 解碼（SWF 的 ZWS）：matrix_range_core 先載入同一個包裝，matrix_lzma_core 才拿得到 FaMatrixRange
function embedMatrixLzma() {
    const rd = (f) => fs.readFileSync(resolveSrc(root, f), 'utf8').replace(/\r\n/g, '\n');
    const range = rd('renderer/src/algo/matrix_range_core.js'), lzma = rd('renderer/src/algo/matrix_lzma_core.js');
    const a = src.indexOf('/* MXLZ-BEGIN */'), b = src.indexOf('/* MXLZ-END */'); if (a < 0 || b < 0) throw new Error('找不到 MXLZ 標記');
    src = src.slice(0, a) + '/* MXLZ-BEGIN */\nconst FaMatrixLzma = (function () {\nconst holder = {};\n(function (module, self) {\n' + range + '\n}).call(null, undefined, holder);\n(function (module, self) {\n' + lzma + '\n}).call(null, undefined, holder);\nreturn holder.FaMatrixLzma;\n})();\n' + src.slice(b);
    console.log('已更新 FaMatrixLzma（' + (range.length + lzma.length) + ' 字元）');
}
embedMatrixLzma();
// 主行程的 SQLite 引擎（sqlite-engine.js）要自帶 SQL 語句切分器（renderer/src 不進安裝包）
function embedSqlSplit() {
    const ef = resolveSrc(root, 'sqlite-engine.js'); if (!fs.existsSync(ef)) return;
    let e = fs.readFileSync(ef, 'utf8'); const crlfE = e.includes('\r\n'); e = e.replace(/\r\n/g, '\n');
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/sql/sql_split.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = e.indexOf('/* SPLIT-SRC-BEGIN */'), b = e.indexOf('/* SPLIT-SRC-END */'); if (a < 0 || b < 0) throw new Error('找不到 SPLIT-SRC 標記');
    e = e.slice(0, a) + '/* SPLIT-SRC-BEGIN */\nconst SPLIT_SRC = ' + JSON.stringify(core) + ';\n' + e.slice(b);
    fs.writeFileSync(ef, crlfE ? e.replace(/\n/g, '\r\n') : e); console.log('已更新 sqlite-engine.js 的切分器（' + core.length + ' 字元）');
}
embedSqlSplit();
// FAP 檔案系統的 worker 程式（fapfs_worker.js）內嵌進 fapfs_transport.js 的字串常數（不能用 function.toString()：建置的壓縮器會改掉變數名稱）
function embedWasmWorker() {
    const tf = resolveSrc(root, 'renderer/src/sql/wasm_engine.js'); let e = fs.readFileSync(tf, 'utf8'); const crlfE = e.includes('\r\n'); e = e.replace(/\r\n/g, '\n');
    const rd = (n) => fs.readFileSync(resolveSrc(root, 'renderer/src/sql/' + n), 'utf8').replace(/\r\n/g, '\n');
    const core = rd('sql_split.js') + '\n' + rd('wasm_ops.js') + '\n' + rd('wasm_vfs.js') + '\n' + rd('wasm_worker.js');
    const a = e.indexOf('/* WASM-WORKER-SRC-BEGIN */'), b = e.indexOf('/* WASM-WORKER-SRC-END */'); if (a < 0 || b < 0) throw new Error('找不到 WASM-WORKER-SRC 標記');
    e = e.slice(0, a) + '/* WASM-WORKER-SRC-BEGIN */\n    const WORKER_SRC = ' + JSON.stringify(core) + ';\n    ' + e.slice(b);
    fs.writeFileSync(tf, crlfE ? e.replace(/\n/g, '\r\n') : e); console.log('已更新 wasm_engine.js 的 worker 程式（' + core.length + ' 字元）');
}
function embedFapWorker() {
    const tf = resolveSrc(root, 'renderer/src/terminal/fapfs_transport.js'); let e = fs.readFileSync(tf, 'utf8'); const crlfE = e.includes('\r\n'); e = e.replace(/\r\n/g, '\n');
    const core = fs.readFileSync(resolveSrc(root, 'renderer/src/terminal/fapfs_worker.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = e.indexOf('/* WORKER-SRC-BEGIN */'), b = e.indexOf('/* WORKER-SRC-END */'); if (a < 0 || b < 0) throw new Error('找不到 WORKER-SRC 標記');
    e = e.slice(0, a) + '/* WORKER-SRC-BEGIN */\n    const WORKER_SRC = ' + JSON.stringify(core) + ';\n    ' + e.slice(b);
    fs.writeFileSync(tf, crlfE ? e.replace(/\n/g, '\r\n') : e); console.log('已更新 fapfs_transport.js 的 worker 程式（' + core.length + ' 字元）');
}

// /media-presentation：簡報播放器（外掛移植）與主機轉接層。播放器的各個模組以字串內嵌，第一次用到時才注入頁面
function embedDeck() {
    const dir = resolveSrc(root, 'renderer/src/deck'); const map = {};
    for (const n of ['viewer3d', 'viewer2d', 'video_export', 'rpg_art', 'sprite_pixel', 'sprite_raster', 'char_model', 'pixel_art', 'deck_core', 'deck_sfx', 'stage_core', 'rpg_plan', 'deck_stage3d', 'deck_code', 'deck_quiz', 'deck_widget', 'deck_player', 'deck_pack', 'deck_export']) map[n] = fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n');
    map.css = fs.readFileSync(path.join(dir, 'deck.css'), 'utf8').replace(/\r\n/g, '\n');
    map.topics = JSON.parse(fs.readFileSync(path.join(dir, 'deck_topics.json'), 'utf8'));
    let a = src.indexOf('/* DECKSRC-BEGIN */'), b = src.indexOf('/* DECKSRC-END */'); if (a < 0 || b < 0) throw new Error('找不到 DECKSRC 標記');
    src = src.slice(0, a) + '/* DECKSRC-BEGIN */\nconst FA_DECK_SRC = ' + JSON.stringify(map) + ';\n' + src.slice(b);
    const host = ['deck_host.js', 'deck_tools.js'].map((n) => fs.readFileSync(path.join(dir, n), 'utf8').replace(/\r\n/g, '\n')).join('\n');
    a = src.indexOf('/* DECKHOST-BEGIN */'); b = src.indexOf('/* DECKHOST-END */'); if (a < 0 || b < 0) throw new Error('找不到 DECKHOST 標記');
    src = src.slice(0, a) + '/* DECKHOST-BEGIN */\n' + host + '\n' + src.slice(b);
    console.log('已更新簡報元件（' + Object.keys(map).length + ' 個，共 ' + Object.values(map).reduce((s, x) => s + (typeof x === 'string' ? x.length : 0), 0) + ' 字元）與轉接層');
}
embedDeck();

// 遠端群組：核心（純邏輯＋加密）、傳輸層（Supabase 即時通道）、主機轉接層（右上角面板）
function embedRemote() {
    const dir = resolveSrc(root, 'renderer/src/remote'); const rd = (n) => fs.readFileSync(path.join(dir, n), 'utf8').replace(/\r\n/g, '\n');
    const wrap = (name, code) => 'const ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + code + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n';
    const a = src.indexOf('/* REMOTE-BEGIN */'), b = src.indexOf('/* REMOTE-END */'); if (a < 0 || b < 0) throw new Error('找不到 REMOTE 標記');
    const body = wrap('FaRemoteGroup', rd('rg_core.js')) + wrap('FaRemoteTransport', rd('rg_transport_supabase.js')) + wrap('FaRemoteTransportKv', rd('rg_transport_kv.js')) + wrap('FaRemoteFiles', rd('rg_files.js')) + wrap('FaRemotePatch', rd('rg_patch.js')) + wrap('FaEditSession', rd('rg_session.js')) + wrap('FaRemoteEdit', rd('rg_edit.js')) + wrap('FaEditCollab', rd('rg_collab.js')) + rd('rg_host.js') + rd('rg_dispatch.js') + '\n';
    src = src.slice(0, a) + '/* REMOTE-BEGIN */\n' + body + src.slice(b);
    console.log('已更新遠端群組（' + body.length + ' 字元）');
}
embedRemote();


// /edit-svg、/edit-picture（與 /edit-3d-model）：共用外框、編輯器本體（外掛移植，純函式加 DOM）與主機轉接層。順序＝相依順序（依賴的 const 要先定義）
const EDIT_MODULES = [['edit_objects_core', 'EDOBJ', 'FaEditObjects'], ['edit_viewport', 'EDVP', 'FaEditViewport'], ['edit_store', 'EDSTORE', 'FaEditStore'], ['picture_source', 'EDPSRC', 'FaPictureSource'], ['edit_pictures', 'EDPICS', 'FaEditPictures'], ['edit_i18n', 'EDI18N', 'FaEditI18n'], ['edit_import', 'EDIMPORT', 'FaEditImport'], ['edit_shell', 'EDSHELL', 'FaEditShell'],
    ['edit_offline', 'EDOFF', 'FaEditOffline'], ['edit_cases', 'EDCASES', 'FaEditCases'], ['subject_research', 'SUBJRES', 'FaSubjectResearch'], ['subject_3d', 'SUBJ3D', 'FaSubject3d'], ['parts_sheet', 'PSHEET', 'FaPartsSheet'], ['cad_sheet', 'CADSHEET', 'FaCadSheet'], ['edit_svg_core', 'EDSVG', 'FaEditSvg'], ['svg_import', 'EDSVGIMP', 'FaSvgImport'], ['svg_trace', 'EDTRACE', 'FaSvgTrace'], ['edit_svg_ui', 'EDSVGUI', 'FaEditSvgUI'], ['text_core', 'EDTEXT', 'FaEditText'], ['text_ui', 'EDTEXTUI', 'FaEditTextUI'], ['sheet_formula', 'EDSHEETF', 'FaSheetFormula'], ['sheet_core', 'EDSHEET', 'FaEditSheet'], ['sheet_ui', 'EDSHEETUI', 'FaEditSheetUI'], ['docx_core', 'EDDOCX', 'FaEditDocx'], ['docx_ui', 'EDDOCXUI', 'FaEditDocxUI'], ['local_file', 'EDLOCALFILE', 'FaLocalFile'], ['pic_fx', 'EDPFX', 'FaPicFx'], ['pic_detail', 'EDPDET', 'FaPicDetail'], ['edit_picture_core', 'EDPIC', 'FaEditPicture'], ['picture_import', 'EDPICIMP', 'FaPictureImport'], ['edit_picture_ui', 'EDPICUI', 'FaEditPictureUI'], ['edit_picture_i18n', 'EDPICI18N', 'FaEditPictureI18n'],
    ['mesh_gen', 'MESHGEN', 'FaMeshGen'], ['edit3d_core', 'ED3D', 'FaEdit3d'], ['edit3d_part_core', 'ED3DP', 'FaEdit3dPart'], ['edit3d_import', 'ED3DIMP', 'FaEdit3dImport'], ['edit3d_ui', 'ED3DUI', 'FaEdit3dUI']];
function embedEdit() {
    const dir = resolveSrc(root, 'renderer/src/edit');
    for (const [fn, mark, name] of EDIT_MODULES) {
        const pf = path.join(dir, fn + '.js'); if (!fs.existsSync(pf)) continue;
        const core = fs.readFileSync(pf, 'utf8').replace(/\r\n/g, '\n');
        let a = src.indexOf('/* ' + mark + '-BEGIN */'), b = src.indexOf('/* ' + mark + '-END */');
        if (a < 0 || b < 0) {   // 新的模組：標記自動放在前一個模組的後面
            const k = EDIT_MODULES.findIndex((x) => x[0] === fn), prev = EDIT_MODULES.slice(0, k).reverse().find((x) => src.indexOf('/* ' + x[1] + '-END */') >= 0); if (!prev) throw new Error('找不到 ' + mark + ' 標記');
            const at = src.indexOf('/* ' + prev[1] + '-END */') + ('/* ' + prev[1] + '-END */').length; src = src.slice(0, at) + '\n/* ' + mark + '-BEGIN */\n/* ' + mark + '-END */' + src.slice(at); a = src.indexOf('/* ' + mark + '-BEGIN */'); b = src.indexOf('/* ' + mark + '-END */');
        }
        src = src.slice(0, a) + '/* ' + mark + '-BEGIN */\nconst ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
        console.log('已更新 ' + name + '（' + core.length + ' 字元）');
    }
    const host = ['edit_host.js', 'edit3d_host.js', 'docs_host.js', 'sheet_host.js', 'docx_host.js', 'file_host.js', 'collab_host.js'].filter((n) => fs.existsSync(path.join(dir, n))).map((n) => fs.readFileSync(path.join(dir, n), 'utf8').replace(/\r\n/g, '\n')).join('\n');
    const a = src.indexOf('/* EDITHOST-BEGIN */'), b = src.indexOf('/* EDITHOST-END */'); if (a < 0 || b < 0) throw new Error('找不到 EDITHOST 標記');
    src = src.slice(0, a) + '/* EDITHOST-BEGIN */\n' + host + '\n' + src.slice(b);
    console.log('已更新 FaEditHost（' + host.length + ' 字元）');
}
embedEdit();

// /edit-game-2d、/edit-game-3d：遊戲編輯器的各模組（純函式核心＋畫面）與主機轉接層，放在 FaEditHost 之後；FAGAME_SRC 是匯出網頁版要打包的引擎原始碼（字串）
const GAME_MODULES = [['game_vocab', 'FaGameVocab'], ['game_templates', 'FaGameTemplates'], ['game_core', 'FaGame'], ['game_sim', 'FaGameSim'], ['game_render2d', 'FaGameRender2d'], ['game_audio', 'FaGameAudio'], ['game_uml', 'FaGameUml'], ['game_pack', 'FaGamePack'], ['game_gen', 'FaGameGen'], ['game_ui', 'FaGameUI']];
function embedGame() {
    const dir = resolveSrc(root, 'renderer/src/game'); if (!fs.existsSync(dir)) return;
    const rd = (n) => fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const parts = [];
    const map = {}; for (const [fn, nm] of [['game_vocab', 'vocab'], ['game_sim', 'sim'], ['game_render2d', 'render2d'], ['game_audio', 'audio']]) map[nm] = rd(fn);
    parts.push('const FAGAME_SRC = ' + JSON.stringify(map) + ';');
    for (const [fn, name] of GAME_MODULES) { if (!fs.existsSync(path.join(dir, fn + '.js'))) continue; parts.push('const ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + rd(fn) + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();'); }
    parts.push(rd('game_host'));
    let a = src.indexOf('/* GAME-BEGIN */'), b = src.indexOf('/* GAME-END */');
    if (a < 0 || b < 0) { const e = src.indexOf('/* EDITHOST-END */'); if (e < 0) throw new Error('找不到 EDITHOST-END 標記'); const at = e + '/* EDITHOST-END */'.length; src = src.slice(0, at) + '\n/* GAME-BEGIN */\n/* GAME-END */' + src.slice(at); a = src.indexOf('/* GAME-BEGIN */'); b = src.indexOf('/* GAME-END */'); }
    src = src.slice(0, a) + '/* GAME-BEGIN */\n' + parts.join('\n') + '\n' + src.slice(b);
    console.log('已更新遊戲編輯器（' + parts.join('').length + ' 字元）');
}
embedGame();

// AIDoc 除錯定位器的純函式模組（backtrace／log／位址 → 原始碼位置；移植自 Redmine 外掛的 AIDoc，見 DESIGN.aidoc-locator.md）。順序＝相依順序（elf 用 trace 的 cleanFunc）；標記不存在時自動放在 SUBJ3D-END 後面
function embedAidoc() {
    const dir = resolveSrc(root, 'renderer/src/aidoc'); if (!fs.existsSync(dir)) return;
    let prevEnd = '/* SUBJ3D-END */';
    for (const [fn, mark, name] of [['trace', 'AIDTRACE', 'FaAidocTrace'], ['elf', 'AIDELF', 'FaAidocElf'], ['triage', 'AIDTRIAGE', 'FaLogTriage']]) {
        const core = fs.readFileSync(path.join(dir, fn + '.js'), 'utf8').replace(/\r\n/g, '\n');
        let a = src.indexOf('/* ' + mark + '-BEGIN */'), b = src.indexOf('/* ' + mark + '-END */');
        if (a < 0 || b < 0) {
            const at = src.indexOf(prevEnd); if (at < 0) throw new Error('找不到 ' + prevEnd + ' 標記');
            const cut = at + prevEnd.length;
            src = src.slice(0, cut) + '\n/* ' + mark + '-BEGIN */\n/* ' + mark + '-END */' + src.slice(cut);
            a = src.indexOf('/* ' + mark + '-BEGIN */'); b = src.indexOf('/* ' + mark + '-END */');
        }
        src = src.slice(0, a) + '/* ' + mark + '-BEGIN */\nconst ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
        prevEnd = '/* ' + mark + '-END */';
        console.log('已更新 ' + name + '（' + core.length + ' 字元）');
    }
}
embedAidoc();

// /image-to-3d：圖片轉 3D 的純函式核心（renderer/src/media/image3d_core.js → FaImage3d），放在 AIDTRIAGE 區塊之後
function embedImage3d() {
    const fp = resolveSrc(root, 'renderer/src/media/image3d_core.js'); if (!fs.existsSync(fp)) return;
    const core = fs.readFileSync(fp, 'utf8').replace(/\r\n/g, '\n'), mark = 'IMG3D', name = 'FaImage3d';
    let a = src.indexOf('/* ' + mark + '-BEGIN */'), b = src.indexOf('/* ' + mark + '-END */');
    if (a < 0 || b < 0) {
        const at = src.indexOf('/* AIDTRIAGE-END */'); if (at < 0) throw new Error('找不到 AIDTRIAGE-END 標記');
        const cut = at + '/* AIDTRIAGE-END */'.length;
        src = src.slice(0, cut) + '\n/* ' + mark + '-BEGIN */\n/* ' + mark + '-END */' + src.slice(cut);
        a = src.indexOf('/* ' + mark + '-BEGIN */'); b = src.indexOf('/* ' + mark + '-END */');
    }
    src = src.slice(0, a) + '/* ' + mark + '-BEGIN */\nconst ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
    // 同一份核心再包成 Worker 原始碼：重運算（網格、分割後處理）不佔主執行緒（手機上會卡死）
    const wmark = 'IMG3DWORKER'; let wa = src.indexOf('/* ' + wmark + '-BEGIN */'), wb = src.indexOf('/* ' + wmark + '-END */');
    if (wa < 0 || wb < 0) { const at = src.indexOf('/* ' + mark + '-END */') + ('/* ' + mark + '-END */').length; src = src.slice(0, at) + '\n/* ' + wmark + '-BEGIN */\n/* ' + wmark + '-END */' + src.slice(at); wa = src.indexOf('/* ' + wmark + '-BEGIN */'); wb = src.indexOf('/* ' + wmark + '-END */'); }
    const glue = "self.onmessage = function (ev) { var m = ev.data || {}; try { self.postMessage({ ok: true, r: self.FaImage3d[m.fn].apply(null, m.args || []) }); } catch (e) { self.postMessage({ ok: false, error: String((e && e.message) || e) }); } };";
    src = src.slice(0, wa) + '/* ' + wmark + '-BEGIN */\nconst FA_IMG3D_WORKER_SRC = ' + JSON.stringify(core + '\n' + glue).split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029') + ';\n' + src.slice(wb);
    console.log('已更新 ' + name + '（' + core.length + ' 字元）與 Worker 原始碼');
}
embedImage3d();

// 音樂領域:renderer/src/music/*.js 的純函式模組(順序＝相依順序),放在 IMG3DWORKER 區塊之後;網頁版延遲載入區塊的拆法同其他模組
function embedMusic() {
    const dir = resolveSrc(root, 'renderer/src/music'); if (!fs.existsSync(dir)) return;
    let prevEnd = '/* IMG3DWORKER-END */';
    for (const [fn, mark, name] of [['midi_core', 'MUSICMIDI', 'FaMidi'], ['midi_open', 'MUSICOPEN', 'FaMidiOpen'], ['midi_play', 'MUSICPLAY', 'FaMidiPlay'], ['midi_opl2', 'MUSICOPL2', 'FaMidiOpl'], ['soundtrack', 'MUSICSOUNDTRACK', 'FaSoundtrack'], ['midi_edit', 'MUSICEDIT', 'FaMidiEdit'], ['music_compose', 'MUSICCOMPOSE', 'FaMidiCompose'], ['compose_plan', 'MUSICPLAN', 'FaComposePlan'], ['compose_tree', 'MUSICTREE', 'FaComposeTree'], ['midigen_bridge', 'MUSICBRIDGE', 'FaMidigenBridge'], ['note_postprocess', 'MUSICNP', 'FaNotePost'], ['drum_flux', 'MUSICDRUM', 'FaDrumFlux'], ['audio_dsp', 'MUSICDSP', 'FaAudioDsp'], ['audio_to_midi', 'MUSICA2M', 'FaAudioToMidi'], ['audio_pipeline', 'MUSICA2MPIPE', 'FaAudioPipeline'], ['basic_pitch', 'MUSICBP', 'FaBasicPitch'], ['instrument_classify', 'MUSICIC', 'FaInstrumentClassify'], ['audio_models', 'MUSICMODELS', 'FaAudioModels'], ['audio_runtime', 'MUSICRT', 'FaAudioRuntime'], ['native_ort', 'MUSICNATIVE', 'FaNativeOrt'], ['famitracker', 'MUSICFAMI', 'FaFamiTracker'], ['midi_ui', 'MUSICUI', 'FaMidiUI'], ['virtual_piano', 'MUSICVPIANO', 'FaVirtualPiano'], ['midi_editor_ui', 'MUSICEDITUI', 'FaMidiEditUI'], ['music_knowledge', 'MUSICKNOW', 'FaMusicKnowledge']]) {
        const fp = path.join(dir, fn + '.js'); if (!fs.existsSync(fp)) continue;
        const core = fs.readFileSync(fp, 'utf8').replace(/\r\n/g, '\n');
        let a = src.indexOf('/* ' + mark + '-BEGIN */'), b = src.indexOf('/* ' + mark + '-END */');
        if (a < 0 || b < 0) {
            const at = src.indexOf(prevEnd); if (at < 0) throw new Error('找不到 ' + prevEnd + ' 標記');
            const cut = at + prevEnd.length;
            src = src.slice(0, cut) + '\n/* ' + mark + '-BEGIN */\n/* ' + mark + '-END */' + src.slice(cut);
            a = src.indexOf('/* ' + mark + '-BEGIN */'); b = src.indexOf('/* ' + mark + '-END */');
        }
        src = src.slice(0, a) + '/* ' + mark + '-BEGIN */\nconst ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
        prevEnd = '/* ' + mark + '-END */';
        console.log('已更新 ' + name + '(' + core.length + ' 字元)');
    }
}
embedMusic();

// 斜線指令的檔案來源純函式（FaFileSource）：renderer/src/filesource/file_source_core.js，放在 MUSICKNOW 區塊之後（標記不存在就接在它後面）
function embedFileSource() {
    const fp = resolveSrc(root, 'renderer/src/filesource/file_source_core.js'); if (!fs.existsSync(fp)) return;
    const mark = 'FILESOURCE', name = 'FaFileSource', prevEnd = '/* MUSICKNOW-END */';
    const core = fs.readFileSync(fp, 'utf8').replace(/\r\n/g, '\n');
    let a = src.indexOf('/* ' + mark + '-BEGIN */'), b = src.indexOf('/* ' + mark + '-END */');
    if (a < 0 || b < 0) {
        const at = src.indexOf(prevEnd); if (at < 0) throw new Error('找不到 ' + prevEnd + ' 標記');
        const cut = at + prevEnd.length;
        src = src.slice(0, cut) + '\n/* ' + mark + '-BEGIN */\n/* ' + mark + '-END */' + src.slice(cut);
        a = src.indexOf('/* ' + mark + '-BEGIN */'); b = src.indexOf('/* ' + mark + '-END */');
    }
    src = src.slice(0, a) + '/* ' + mark + '-BEGIN */\nconst ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();\n' + src.slice(b);
    console.log('已更新 ' + name + '(' + core.length + ' 字元)');
}
embedFileSource();

// /media-transcribe 的解碼退路純函式（FaTranscodeFallback）：renderer/src/media/transcode_fallback_core.js，放在 FILESOURCE 區塊之後
function embedTranscodeFallback() {
    const fp = resolveSrc(root, 'renderer/src/media/transcode_fallback_core.js'); if (!fs.existsSync(fp)) return;
    const mark = 'TRANSCODEFB', name = 'FaTranscodeFallback', prevEnd = '/* FILESOURCE-END */';
    const core = fs.readFileSync(fp, 'utf8').replace(/\r\n/g, '\n');
    let a = src.indexOf('/* ' + mark + '-BEGIN */'), b = src.indexOf('/* ' + mark + '-END */');
    if (a < 0 || b < 0) {
        const at = src.indexOf(prevEnd); if (at < 0) throw new Error('找不到 ' + prevEnd + ' 標記');
        const cut = at + prevEnd.length;
        src = src.slice(0, cut) + '\n/* ' + mark + '-BEGIN */\n/* ' + mark + '-END */' + src.slice(cut);
        a = src.indexOf('/* ' + mark + '-BEGIN */'); b = src.indexOf('/* ' + mark + '-END */');
    }
    src = src.slice(0, a) + '/* ' + mark + '-BEGIN */\nconst ' + name + ' = (function () {\nconst holder = {}, mod = { exports: {} };\n(function (module, self) {\n' + core + '\n}).call(null, mod, holder);\nreturn mod.exports;\n})();\n' + src.slice(b);
    console.log('已更新 ' + name + '(' + core.length + ' 字元)');
}
embedTranscodeFallback();

// /edit-media-presentation：簡報編輯器（簡報檔的物件模型、畫面、主機轉接層），放在 GAME 區塊之後（要用 FaEditShell 與 FaEditHost）
function embedDeckEdit() {
    const dir = resolveSrc(root, 'renderer/src/deck'); if (!fs.existsSync(path.join(dir, 'deck_edit_core.js'))) return;
    const rd = (n) => fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const parts = [];
    for (const [fn, name] of [['deck_edit_core', 'FaDeckEdit'], ['deck_import', 'FaDeckImport'], ['deck_edit_ui', 'FaDeckEditUI'], ['deck_live', 'FaDeckLive']]) parts.push('const ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + rd(fn) + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();');
    parts.push(rd('deck_edit_host')); parts.push(rd('deck_live_host'));
    let a = src.indexOf('/* DECKEDIT-BEGIN */'), b = src.indexOf('/* DECKEDIT-END */');
    if (a < 0 || b < 0) { const e = src.indexOf('/* GAME-END */'); if (e < 0) throw new Error('找不到 GAME-END 標記'); const at = e + '/* GAME-END */'.length; src = src.slice(0, at) + '\n/* DECKEDIT-BEGIN */\n/* DECKEDIT-END */' + src.slice(at); a = src.indexOf('/* DECKEDIT-BEGIN */'); b = src.indexOf('/* DECKEDIT-END */'); }
    src = src.slice(0, a) + '/* DECKEDIT-BEGIN */\n' + parts.join('\n') + '\n' + src.slice(b);
    console.log('已更新簡報編輯器（' + parts.join('').length + ' 字元）');
}
embedDeckEdit();

// 離線 harness(通用核心 FaHarness＋主機轉接層 FaHarnessHost),放在 DECKEDIT 區塊之後、VIDEOEDIT 之前(領域與編輯器掛在它上面)
function embedHarness() {
    const dir = resolveSrc(root, 'renderer/src/harness'); if (!fs.existsSync(path.join(dir, 'harness_host.js'))) return;
    const rd = (n) => fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const cdir = resolveSrc(root, 'renderer/src/catalog'); const rc = (n) => fs.readFileSync(path.join(cdir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const wrap = (code) => '(function (module) {\n' + code + '\n}).call(window, undefined);'; const rj = (d, file, v) => 'window.' + v + ' = ' + JSON.stringify(JSON.parse(fs.readFileSync(path.join(d, file), 'utf8'))) + ';'; const parts = [wrap(rd('intent_harness')), wrap(rd('experience_core')), wrap(rd('normalize_core')), rj(dir, 'normalize.json', 'FaHarnessNormTable'), wrap(rc('embed_ladder_core')), wrap(rc('practice_core')), rj(cdir, 'practice_units.json', 'FaPracticeUnits'), wrap(rd('choice_core')), wrap(rd('teacher_stuck_core')), wrap(rd('holdout_core')), rd('harness_host')];
    let a = src.indexOf('/* HARNESS-BEGIN */'), b = src.indexOf('/* HARNESS-END */');
    if (a < 0 || b < 0) { const e = src.indexOf('/* DECKEDIT-END */'); if (e < 0) throw new Error('找不到 DECKEDIT-END 標記'); const at = e + '/* DECKEDIT-END */'.length; src = src.slice(0, at) + '\n/* HARNESS-BEGIN */\n/* HARNESS-END */' + src.slice(at); a = src.indexOf('/* HARNESS-BEGIN */'); b = src.indexOf('/* HARNESS-END */'); }
    src = src.slice(0, a) + '/* HARNESS-BEGIN */\n' + parts.join('\n') + '\n' + src.slice(b);
    console.log('已更新離線 harness(' + parts.join('').length + ' 字元)');
}
embedHarness();

// 環境基準線（FaEnv 純函式核心＋FaEnvHost 主機轉接層）：放在 HARNESS 區塊之後
function embedEnv() {
    const dir = resolveSrc(root, 'renderer/src/env'); if (!fs.existsSync(path.join(dir, 'env_host.js'))) return;
    const rd = (n) => fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const parts = ['(function (module) {\n' + rd('env_profile') + '\n}).call(window, undefined);', '(function (module) {\n' + rd('swap') + '\n}).call(window, undefined);', rd('env_host')];
    let a = src.indexOf('/* ENV-BEGIN */'), b = src.indexOf('/* ENV-END */');
    if (a < 0 || b < 0) { const e = src.indexOf('/* HARNESS-END */'); if (e < 0) throw new Error('找不到 HARNESS-END 標記'); const at = e + '/* HARNESS-END */'.length; src = src.slice(0, at) + '\n/* ENV-BEGIN */\n/* ENV-END */' + src.slice(at); a = src.indexOf('/* ENV-BEGIN */'); b = src.indexOf('/* ENV-END */'); }
    src = src.slice(0, a) + '/* ENV-BEGIN */\n' + parts.join('\n') + '\n' + src.slice(b);
    console.log('已更新環境基準線（' + parts.join('').length + ' 字元）');
}
embedEnv();

// /edit-video:影片逐字稿編輯器(window 上的 TwVideo* 全域)＋主機轉接層,放在 DECKEDIT 區塊之後(要用 FaEditHost、FaEditStore、FaWin)
function embedVideoEdit() {
    const dir = resolveSrc(root, 'renderer/src/video'); if (!fs.existsSync(path.join(dir, 'video_host.js'))) return;
    const rd = (n) => fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const parts = [];
    // 這些檔案是 UMD／(function (root) {…}(window)):module 設成 undefined,走「掛到 self(window)」那條路
    for (const fn of ['video_edit_core', 'video_timeline', 'video_plans', 'video_semantics', 'video_jobs', 'video_intent', 'video_source_picker', 'video_tts_dialog', 'video_edit_ai', 'video_edit_ui']) parts.push('(function (module) {\n' + rd(fn) + '\n}).call(window, undefined);');
    parts.push('(function (module) {\n' + fs.readFileSync(resolveSrc(root, 'renderer/src/edit/doc_semantics.js'), 'utf8').replace(/\r\n/g, '\n') + '\n}).call(window, undefined);');   // 表格／文字／Word 的離線 harness 領域（要在 HARNESS 之後）
    parts.push(rd('video_host'));
    parts.push(fs.readFileSync(resolveSrc(root, 'renderer/src/edit/docs_offline_host.js'), 'utf8').replace(/\r\n/g, '\n'));
    let a = src.indexOf('/* VIDEOEDIT-BEGIN */'), b = src.indexOf('/* VIDEOEDIT-END */');
    if (a < 0 || b < 0) { const e = src.indexOf('/* DECKEDIT-END */'); if (e < 0) throw new Error('找不到 DECKEDIT-END 標記'); const at = e + '/* DECKEDIT-END */'.length; src = src.slice(0, at) + '\n/* VIDEOEDIT-BEGIN */\n/* VIDEOEDIT-END */' + src.slice(at); a = src.indexOf('/* VIDEOEDIT-BEGIN */'); b = src.indexOf('/* VIDEOEDIT-END */'); }
    src = src.slice(0, a) + '/* VIDEOEDIT-BEGIN */\n' + parts.join('\n') + '\n' + src.slice(b);
    console.log('已更新影片逐字稿編輯器(' + parts.join('').length + ' 字元)');
}
embedVideoEdit();

// computer use 的渲染端（工具、/computer、視覺模型慢路徑）：整個檔案本身就定義 const FaComputerHost，放在 DECKEDIT 區塊之後
function embedComputer() {
    const dir = resolveSrc(root, 'renderer/src/computer'); if (!fs.existsSync(path.join(dir, 'computer_host.js'))) return;
    const rd = (n) => fs.readFileSync(path.join(dir, n + '.js'), 'utf8').replace(/\r\n/g, '\n'); const parts = [];
    for (const [fn, name] of [['computer_core', 'FaComputerCore'], ['computer_vision', 'FaComputerVision']]) parts.push('const ' + name + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + rd(fn) + '\n}).call(null, undefined, holder);\nreturn holder.' + name + ';\n})();');
    parts.push(rd('computer_host'));
    const code = parts.join('\n');
    let a = src.indexOf('/* COMPUTER-BEGIN */'), b = src.indexOf('/* COMPUTER-END */');
    if (a < 0 || b < 0) { const e = src.indexOf('/* DECKEDIT-END */'); if (e < 0) throw new Error('找不到 DECKEDIT-END 標記'); const at = e + '/* DECKEDIT-END */'.length; src = src.slice(0, at) + '\n/* COMPUTER-BEGIN */\n/* COMPUTER-END */' + src.slice(at); a = src.indexOf('/* COMPUTER-BEGIN */'); b = src.indexOf('/* COMPUTER-END */'); }
    src = src.slice(0, a) + '/* COMPUTER-BEGIN */\n' + code + '\n' + src.slice(b);
    console.log('已更新 FaComputerHost（' + code.length + ' 字元）');
}
embedComputer();

// 全語音 Live（階段 B）：三個純邏輯模組，各自夾在 <NAME>-BEGIN／<NAME>-END 之間，結果是同名全域常數。
function embedLiveModule(markName, globalName, relPath) {
    const core = fs.readFileSync(resolveSrc(root, relPath), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* ' + markName + '-BEGIN */'), b = src.indexOf('/* ' + markName + '-END */');
    if (a < 0 || b < 0) throw new Error('找不到 ' + markName + ' 標記');
    src = src.slice(0, a) + '/* ' + markName + '-BEGIN */\nconst ' + globalName + ' = (function () {\nconst holder = {};\n(function (module, self) {\n' + core + '\n}).call(null, undefined, holder);\nreturn holder.' + globalName + ';\n})();\n' + src.slice(b);
    console.log('已更新 ' + globalName + '（' + core.length + ' 字元）');
}
embedLiveModule('LIVEQ', 'FaLiveQueue', 'renderer/src/voice/live_queue.js');
embedLiveModule('LIVECTRL', 'FaLiveController', 'renderer/src/voice/live_controller.js');
embedLiveModule('LIVELOOP', 'FaLiveLoop', 'renderer/src/voice/live_loop.js');
// 聲紋（階段 C）：特徵、嵌入、儲存與比對
embedLiveModule('FBANK', 'FaFbank', 'renderer/src/voice/fbank.js');
embedLiveModule('ECAPA', 'FaEcapaEmbed', 'renderer/src/voice/ecapa_embed.js');
embedLiveModule('VPSTORE', 'FaVoiceprintStore', 'renderer/src/voice/voiceprint_store.js');

// 離線訓練工作室（DESIGN.TODO.offline-training-studio.md）：
//  STUDIO 區塊＝瀏覽器端的純函式核心（資產／.fatrain／儲存層／trainer 轉接／版面／假伺服器路由），共用一個 holder，結果是常數 FaStudio（FaStudio.FaFatrain …）；
//        另有 FA_STUDIO_LAYOUT_SRC（版面核心原始碼字串，檢視器 iframe 內聯用）與 FA_STUDIO_HOST_FILES（主行程端的 CommonJS 檔案，執行時寫到 <userData>/studio-host/ 由 main-ext.js 載入）。
//  STUDIOVIEW 區塊＝檢視器 HTML 範本（FA_STUDIO_VIEWER_HTML）。
function embedStudio() {
    const dir = resolveSrc(root, 'renderer/src/studio'); if (!fs.existsSync(resolveSrc(root, 'renderer/src/studio/studio_server_core.js'))) return;
    // 工作室子模組依賴 js-gpgpu 套件（require('js-gpgpu/ops/nn_ops.js')）；嵌入的 req 墊片只認相對路徑，
    // 所以這裡把它對映回 FA 的 gpu 模組（../gpu/<檔名>），與搬移前的 FA 原檔相同。
    const rd = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n').replace(/require\((['"])js-gpgpu\/(?:[\w-]+\/)*([\w-]+\.js)\1\)/g, 'require($1../gpu/$2$1)');
    const UMD = ['asset_core', 'fatrain_core', 'storage_core', 'trainer_adapter', 'studio_layout_core', 'lora_registry_core', 'lora_route_core', 'lora_plan_core', 'lora_builtin_core', 'lora_apply_core', 'onnx_patch_core', 'lora_merge_core', 'lora_web_core', 'ingest_core', 'studio_howto_deck', 'model_types_core', 'cudaweb_coverage', 'checkpoint_core', 'llm_full_data', 'llm_full_run', 'llm_full_autoselect', 'hetero_coop_prefs', 'hetero_resources', 'hetero_step', 'hetero_cudaweb', 'llm_full_coop', 'model_eval_core', 'eval_groups_core', 'clean_core', 'builtin_assets_core', 'eval_core', 'sym_suites_core', 'sym_train_core', 'teacher_core', 'source_input_core', 'pipeline_core', 'pipeline_live_core', 'train_advice_core', 'lora_manage_core', 'pipeline_routes_core', 'pipeline_view_core', 'llm_export_core', 'llm_web_core', 'dataset_edit_core', 'dsl_expr_core', 'domain_spec_core', 'domain_eval_core', 'domain_demo_core', 'domain_routes_core', 'vision_core', 'vlm_run', 'vision_encoder_device', 'pixart_cpu', 'pixart_load', 'pixart_init', 'pixart_grad', 'pixart_train', 'pixart_gpu_fast', 'diffusion_port_core', 'studio_server_core']; // pixart_*：js-gpgpu 的 PixArt 移植（移植自 diffusers v0.35.2，從套件讀，不走工作室 MANIFEST）；diffusion_port_core 是工作室的產品接線 // 順序＝相依順序
    let code = 'const FaStudio = (function () {\nconst holder = {};\n';
    for (const n of UMD) code += '(function (module, self) {\n' + rd((/^pixart_/.test(n) ? 'renderer/src/gpu/' : 'renderer/src/studio/') + n + '.js') + '\n}).call(null, undefined, holder);\n';
    code += 'return holder;\n})();\nconst FA_STUDIO_SEED_COUNTS = ' + JSON.stringify(require('./domain-seed-counts.js').seedCounts(root)) + ';\nconst FA_STUDIO_LORA_DATA = ' + JSON.stringify(require('./domain-seed-counts.js').loraDatasets(root)) + '; // 領域包種子題數（建置時由 scripts/domain-seed-counts.js 從 domain_*.test.js 算出；打包後沒有測試檔）\nconst FA_STUDIO_LAYOUT_SRC = ' + lit(rd('renderer/src/studio/studio_layout_core.js')) + ';\nconst FA_STUDIO_LORA_MANAGE_SRC = ' + lit(rd('renderer/src/studio/lora_manage_core.js')) + ';\nconst FA_STUDIO_PIPELINE_VIEW_SRC = ' + lit(rd('renderer/src/studio/pipeline_view_core.js')) + ';\nconst FA_STUDIO_GUIDED_SRC = ' + lit(['guided_entry', 'toolcall_core', 'data_profile', 'profile_report', 'guided_assistant'].map((n) => fs.readFileSync(path.join(STUDIO_DIR, 'core', n + '.js'), 'utf8').replace(/\r\n/g, '\n')).join('\n') + '\n' + fs.readFileSync(path.join(root, 'renderer', 'src', 'studio-glue', 'guide_ask_glue.js'), 'utf8').replace(/\r\n/g, '\n')) + '; // 引導入口核心＋function call 資料與評量＋AI 助理（資料側寫、助理核心；工作室子模組 core/*.js，直接從子模組讀，不走 MANIFEST）；最後接 FA 的 AI 注入點（renderer/src/studio-glue/guide_ask_glue.js）\n';
    // 網頁版 LoRA：三個核心串成一段可在 Worker 內 new Function 執行的原始碼（回傳 FaLoraWeb），見 lora_web_core.js
    let wsrc = 'const holder = {};\n'; for (const n of ['onnx_patch_core', 'lora_merge_core', 'lora_web_core']) wsrc += '(function (module, self) {\n' + rd('renderer/src/studio/' + n + '.js') + '\n}).call(null, undefined, holder);\n';
    wsrc += 'return holder.FaLoraWeb;';
    code += 'const FA_WEBLORA_WORKER_SRC = ' + lit(wsrc) + ';\n';
    // 網頁版頁內訓練 Worker：逐層引擎＋服務＋檢查點＋交換空間，CommonJS 模組用最小 require 墊片串成一段可在 Worker（Blob）內執行的原始碼（見 webtrain_worker_core.js）
    const WT_MODS = ['asset_core', 'fatrain_core', 'onnx_patch_core', 'onnx_grad_core', 'qwen3_graph', 'qwen3_layered_engine', 'swap_store', 'checkpoint_core', 'backend_core', 'bench_core', 'backend_wasm_web', 'web_train_core', 'webtrain_worker_core', 'train_processor_core'];
    let tsrc = 'const MODS = {};\n'; for (const n of WT_MODS) tsrc += 'MODS[' + JSON.stringify(n) + '] = function (module, exports, require) {\n' + rd('renderer/src/studio/' + n + '.js') + '\n};\n';
    tsrc += "const CACHE = {}; function req(p) { const n = String(p).replace(/^(\\.\\.?\\/)+([\\w-]+\\/)*/, '').replace(/\\.js$/, ''); if (CACHE[n]) return CACHE[n].exports; if (!MODS[n]) throw new Error('Worker 內沒有模組 ' + p); const m = { exports: {} }; CACHE[n] = m; MODS[n].call(m.exports, m, m.exports, req); return m.exports; }\n";
    tsrc += "const WH = req('webtrain_worker_core').createWorkerHost({ importModule: (u) => import(u), caches: self.caches, indexedDB: self.indexedDB, fetch: self.fetch.bind(self) });\n";
    tsrc += "self.onmessage = async (ev) => { const d = ev.data || {}; try { const r = await WH.handle(d.op, d.p); const tr = []; if (r && r.bytes && r.bytes.buffer) tr.push(r.bytes.buffer); self.postMessage({ id: d.id, r }, tr); } catch (e) { self.postMessage({ id: d.id, err: String((e && e.message) || e) }); } };\n";
    code += 'const FA_WEBTRAIN_WORKER_SRC = ' + lit(tsrc) + ';\n';
    const HOST = ['backend_core', 'bench_core', 'backend_cpu_js', 'backend_cpu_py', 'backend_planned', 'backend_cudaweb', 'cudaweb_coverage', 'checkpoint_core', 'studio_config_core', 'llm_export_core', 'asset_core', 'ext_job_core', 'llm_scratch_core', 'llm_full_data', 'hetero_cpu_py', 'studio_host'];
    // 主行程端檔案寫成「扁平」資料夾（同一層）：子模組裡的 ../core/x.js、../python/x.py 要改成同層的檔名
    const flat = (s) => s.replace(/require\((['"])(?:\.\.\/)+(?:[\w-]+\/)*([\w-]+\.js)\1\)/g, 'require($1./$2$1)').replace(/path\.join\(__dirname, '(?:\.\.\/)+(?:[\w-]+\/)*([\w.-]+)'\)/g, "path.join(__dirname, '$1')");
    const files = {}; for (const n of HOST) files[n + '.js'] = flat(rd('renderer/src/studio/' + n + '.js'));
    // llm_full 的 cpu-py 路徑：訓練腳本與它 import 的 llm_scratch 一起放進主行程資料夾
    files['hetero_cpu_grad.py'] = rd('renderer/src/studio/hetero_cpu_grad.py'); files['llm_full_cpu.py'] = rd('renderer/src/studio/llm_full_cpu.py'); files['llm_scratch.py'] = rd('renderer/src/studio/llm_scratch.py');
    // B3：VLM 路由的 cpu-py 端（vlm_route_cpu.py 會 import full_param_ref_torch.py）
    // 擴散的 cpu-py 端：diffusion_port_job.py（呼叫 vendored diffusers 0.35.2）與檢查點 v2；llm_full_cpu.py 依 job.diffusion 載入。vendor/diffusers_port 原樣引入（Apache-2.0，改動見 PATCHES.md）
    files['diffusion_port_job.py'] = rd('renderer/src/studio/diffusion_port_job.py'); files['diffusion_ckpt_v2.py'] = rd('renderer/src/studio/diffusion_ckpt_v2.py');
    { const vd = path.join(STUDIO_DIR, 'python', 'vendor', 'diffusers_port'); if (fs.existsSync(vd)) for (const f of fs.readdirSync(vd)) { if (/\.(py|md)$/.test(f) || f === 'LICENSE' || f === 'NOTICE') files['vendor/diffusers_port/' + f] = fs.readFileSync(path.join(vd, f), 'utf8').replace(/\r\n/g, '\n'); } }
    files['vlm_route_cpu.py'] = rd('renderer/src/studio/vlm_route_cpu.py'); files['full_param_ref_torch.py'] = rd('renderer/src/studio/full_param_ref_torch.py');
    // requirements.txt 也要帶：安裝指令（installHint）指向 <studio-host>/lora-train/requirements.txt，沒帶就「File not found」（2026-11-12 使用者實測）
    for (const n of ['train_lora.py', 'lora_common.py', 'requirements.txt', 'train_full.py', 'merge_and_export.py', 'export_onnx.py', 'export_gguf.py']) files['lora-train/' + n] = rd('lora-train/' + n);
    code += 'const FA_STUDIO_HOST_FILES = ' + lit(files) + ';';
    let a = src.indexOf('/* STUDIO-BEGIN */'), b = src.indexOf('/* STUDIO-END */');
    if (a < 0 || b < 0) { const at = src.indexOf('/* AIDOCVIEW-END */'); if (at < 0) throw new Error('找不到 AIDOCVIEW-END 標記'); const cut = at + '/* AIDOCVIEW-END */'.length; src = src.slice(0, cut) + '\n/* STUDIO-BEGIN */\n/* STUDIO-END */\n/* STUDIOVIEW-BEGIN */\n/* STUDIOVIEW-END */' + src.slice(cut); a = src.indexOf('/* STUDIO-BEGIN */'); b = src.indexOf('/* STUDIO-END */'); }
    src = src.slice(0, a) + '/* STUDIO-BEGIN */\n' + code + '\n' + src.slice(b);
    console.log('已更新 FaStudio（' + UMD.length + ' 個核心）與主行程端檔案（' + Object.keys(files).length + ' 個）');
    embed('renderer/src/studio/studio-viewer.template.html', 'STUDIOVIEW-BEGIN', 'STUDIOVIEW-END', 'FA_STUDIO_VIEWER_HTML');
}
embedStudio();

if (crlf) src = src.replace(/\n/g, '\r\n');
// 運算變體調校設定頁（O9）：kernel_select＋kernel_race 串成一段。瀏覽器沒有 module，用 var module 接住 kernel_select 的匯出並掛到 self.FaKernelSelect，
// kernel_race 再從那裡取 KS；new Function(FA_KERNEL_TUNE_SRC)() 回傳 self.FaKernelRace（見 floating-assistant.js 的 _kernelTuneLib）。
{
    const rdK = (p) => fs.readFileSync(resolveSrc(root, p), 'utf8').replace(/\r\n/g, '\n');
    const sK = '(function(){ var module = { exports: {} };\n' + rdK('renderer/src/gpu/kernel_select.js') + '\nself.FaKernelSelect = module.exports; })();\n' +
        '(function(){ var module;\n' + rdK('renderer/src/gpu/kernel_race.js') + '\n})();\nreturn self.FaKernelRace;';
    const aK = src.indexOf('/* KTUNE-BEGIN */'), bK = src.indexOf('/* KTUNE-END */');
    if (aK < 0 || bK < 0) throw new Error('找不到 KTUNE 標記');
    src = src.slice(0, aK) + '/* KTUNE-BEGIN */\nconst FA_KERNEL_TUNE_SRC = ' + lit(sK) + ';\n' + src.slice(bK);
    console.log('已更新 FA_KERNEL_TUNE_SRC（' + sK.length + ' 字元）');
}
// 程式語意與修改提案（renderer/src/codemeaning；vendor 由 scripts/sync-code-meaning.js 從 WebServices 同步）：原始碼字串，第一次用到才執行
{
    const dir = path.join(root, 'renderer/src/codemeaning'), all = {};
    for (const d of ['vendor/ir', 'vendor/javascripts', 'vendor/change', '.']) for (const f of fs.readdirSync(path.join(dir, d)).sort()) if (f.endsWith('.js') && f !== 'bundle.js') all[f.slice(0, -3)] = fs.readFileSync(path.join(dir, d, f), 'utf8').replace(/\r\n/g, '\n');
    all.coding_edit = fs.readFileSync(path.join(root, 'coding-edit.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('/* CODEMEANING-BEGIN */'), b = src.indexOf('/* CODEMEANING-END */'); if (a < 0 || b < 0) throw new Error('找不到 CODEMEANING 標記');
    const text = JSON.stringify(all).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029').replace(/<\/script/gi, '<\\/script');
    src = src.slice(0, a) + '/* CODEMEANING-BEGIN */\nconst FA_CODEMEANING_FILES = ' + text + ';\n' + src.slice(b); console.log('已更新 FA_CODEMEANING_FILES（' + Object.keys(all).length + ' 份，' + text.length + ' 字元）');
}
embedLiveModule('CODEMEANINGB', 'FaCodeMeaningBundle', 'renderer/src/codemeaning/bundle.js');
// 閉包檢查：每個嵌入區塊內的 require 都必須能在區塊內解析；缺一個就讓建置失敗，不寫出產物（2026-11-29 mm_geom、kernel_gen 事故）
{
    const cr = require('./embed-closure-check.js').checkEmbeddedClosures(src);
    if (cr.problems.length) {
        throw new Error('嵌入閉包檢查失敗，未寫出產物（' + cr.problems.length + ' 項）：\n' + cr.problems.slice(0, 30).join('\n'));
    }
    console.log('嵌入閉包檢查通過：' + cr.blocks + ' 個 FA_*_SRC 字串');
}
fs.writeFileSync(file, src);
