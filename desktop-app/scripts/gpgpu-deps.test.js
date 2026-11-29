// gpgpu-deps.js 的單元測試：分類規則、三種邊（require／UMD 全域／依賴注入）、分層違規，以及對真實 gpu 資料夾的已知違規。
// 只讀測試：假資料寫在系統暫存資料夾，測完刪除。
// 用法：node scripts/gpgpu-deps.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { analyze, classify } = require('./gpgpu-deps.js');

// 1) 分類規則
assert.strictEqual(classify('gpu_core.js'), 'base');
assert.strictEqual(classify('nn_ops.js'), 'ops');
assert.strictEqual(classify('cl_front.js'), 'frontend-opencl');
assert.strictEqual(classify('cudaweb_runtime.js'), 'frontend-cudaweb');
assert.strictEqual(classify('qwen_chat.js'), 'client');
assert.strictEqual(classify('nn_ops_test.js'), 'test');
assert.strictEqual(classify('gpu_core.test.js'), 'test');
assert.strictEqual(classify('zzz_unknown.js'), 'unclassified');

// 2) 假資料夾：覆蓋三種邊與違規
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpgpu-deps-'));
try {
  const put = (name, body) => fs.writeFileSync(path.join(dir, name), body, 'utf8');
  put('gpu_core.js', "root.FaGpuCore = {};\n");
  put('nn_ops.js', "(function(root,f){ root.FaNnOps = f(); })(self, function(){ return {}; });\n");
  // 基礎層依賴運算層（違規）＋ require
  put('gpu_fakes.js', "const NN = require('./nn_ops.js');\nmodule.exports = NN;\n");
  // 運算層讀 UMD 全域（同層或上層都可以，這裡讀的是 base 的全域，合法）
  put('mm_ops.js', "const c = self.FaGpuCore;\nmodule.exports = { c };\n");
  // 呼叫端把模組注入給讀 o.nn 的被注入方
  put('frontend_x.js', "function run(o){ return o.nn.matmul(); }\nmodule.exports = { run };\n");
  put('cudaweb_host.js', "const NN = require('./nn_ops.js');\nconst FX = require('./frontend_x.js');\nFX.run({ nn: NN });\nmodule.exports = {};\n");
  // 前端讀 client 的 UMD 全域（違規）
  put('cudaweb_umd.js', "module.exports = self.FaQwenChat;\n");
  put('qwen_chat.js', "(function(root,f){ root.FaQwenChat = f(); })(self, function(){ return {}; });\n");
  // 測試檔的 require 不參與違規
  put('nn_ops_test.js', "const g = require('./gpu_fakes.js');\nmodule.exports = g;\n");

  const r = analyze(dir);
  const has = (arr, pred) => arr.some(pred);
  assert.ok(has(r.edges, (e) => e.from === 'gpu_fakes.js' && e.to === 'nn_ops.js' && e.type === 'require'), 'require 邊');
  assert.ok(has(r.edges, (e) => e.from === 'mm_ops.js' && e.to === 'gpu_core.js' && e.type === 'umd' && e.detail === 'FaGpuCore'), 'UMD 邊');
  assert.ok(has(r.edges, (e) => e.from === 'cudaweb_host.js' && e.to === 'nn_ops.js' && e.type === 'inject' && e.detail === 'nn'), '注入邊');
  assert.ok(has(r.exceptions, (v) => v.from === 'gpu_fakes.js' && v.to === 'nn_ops.js'), 'gpu_fakes 的違規應列為已知例外，不計入 violations');
  assert.ok(has(r.violations, (v) => v.from === 'cudaweb_umd.js' && v.to === 'qwen_chat.js' && v.type === 'umd'), '前端讀 client 全域應違規');
  assert.ok(!has(r.violations, (v) => v.from === 'mm_ops.js'), '運算層讀基礎層全域不應違規');
  assert.ok(!has(r.violations, (v) => v.from === 'nn_ops_test.js'), '測試檔不參與違規判定');
  assert.ok(!has(r.violations, (v) => v.type === 'inject'), '注入接線本身不視為違規（只記錄）');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 3) 真實 gpu 資料夾：已知的違規必須被找到（若日後修掉，這裡要同步改）
// W-8：套件已移到子模組 renderer/src/gpgpu（遞迴掃描子目錄）
const realDir = path.join(__dirname, '..', 'renderer', 'src', 'gpgpu');
const real = analyze(realDir);
// gpu_fakes 留在 FloatingAssistant（renderer/src/gpu），不在子模組，所以例外要從 FA 的 gpu 資料夾掃
const faGpu = analyze(path.join(__dirname, '..', 'renderer', 'src', 'gpu'));
const known = [
  ['gpu_fakes.js', 'nn_ops.js'],
];
for (const [from, to] of known) {
  assert.ok(faGpu.exceptions.some((v) => v.from === from && v.to === to), '已知例外缺失：' + from + ' → ' + to);
}
// W-6：train_fused 已移到 studio/training/，gpu_fakes 改為跨資料夾 require（external edge，不再是 gpu 內例外）
assert.ok(faGpu.externalEdges.some((x) => x.from === 'gpu_fakes.js' && x.to.includes('train_fused')), '應找到 gpu_fakes → studio/training/train_fused 的跨資料夾 require（W-6）');
// W-1 已消除：cudaweb_runtime 不再依賴 train_fused；W-3：kir_host_hooks 本來就是注入（mods），不是全域依賴
assert.ok(!real.violations.some((v) => v.from === 'cudaweb_runtime.js'), 'cudaweb_runtime 不應再有違規（W-1）');
assert.ok(!real.violations.some((v) => v.from === 'kir_host_hooks.js'), 'kir_host_hooks 讀 mods.FaClFront 是注入，不應算全域違規（W-3）');
// W-4 分層決定：onnx_lite 歸基礎、graph_session／onnx_interp／onnx_ops_more 歸運算，三者不再違規
assert.ok(!real.violations.some((v) => v.from === 'graph_session.js' || v.from === 'head_service.js' || v.from === 'infer_poc_core.js'), 'W-4 之後 graph_session、head_service、infer_poc_core 不應違規');
assert.strictEqual(real.violations.length, 0, '真實資料夾的違規應為 0（gpu_fakes 為已知例外）：' + JSON.stringify(real.violations.slice(0, 3)));
assert.ok(real.files.length > 100, '檔案數異常：' + real.files.length);
assert.ok(faGpu.externalEdges.some((x) => x.to.includes('studio-lib/core/llm_full_data.js')), '應找到 FA gpu → studio 的跨資料夾 require');

// 4) studio → gpu（正式程式）：backend_cudaweb.js 直接 require nn_ops 與 train_step_device；studio_host.js 讀 FaCudawebRuntime
const { analyzeStudio, hostRefs } = require('./gpgpu-deps.js');
// W-11：工作室已搬到子模組 renderer/src/studio-lib（backend_cudaweb 在 host/）
const studioDir = path.join(__dirname, '..', 'renderer', 'src', 'studio-lib', 'host');
// studio 掃描用 FA 的 gpu 資料夾（含轉接檔與 train_step_device／gpu_fakes，這些留在 FA）
const st = analyzeStudio(path.join(__dirname, '..', 'renderer', 'src', 'gpu'), studioDir);
assert.ok(st.requires.some((r) => r.from === 'backend_cudaweb.js' && r.to === 'nn_ops.js' && !r.missing), 'studio 直接 require nn_ops');
// W-6：train_step_device 已移到 studio/training/，analyzer 只認 gpu 內的檔，改為直接檢查 require 字串
assert.ok(fs.readFileSync(path.join(studioDir, 'backend_cudaweb.js'), 'utf8').includes("TS: require('../training/train_step_device.js')"), 'backend_cudaweb 的 TS 應指向 studio-lib/training（W-6／W-11）');
// FaCudawebRuntime 來自子模組（cudaweb/），用子模組資料夾掃 UMD 全域
const stG = analyzeStudio(realDir, studioDir);
assert.ok(stG.umd.some((u) => u.from === 'studio_host.js' && u.detail === 'FaCudawebRuntime'), 'studio_host 讀 FaCudawebRuntime');
assert.ok(st.requires.every((r) => !r.missing), 'studio 的 gpu 目標都存在');
// 5) 宿主掃描只看程式行：註解裡的字樣不算
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gpgpu-host-'));
try {
  fs.writeFileSync(path.join(tmp, 'h.js'), "// require('electron') 只是註解\nconst x = require('electron');\n", 'utf8');
  const hr = hostRefs(tmp, ['h.js']);
  assert.strictEqual(hr.length, 1);
  assert.strictEqual(hr[0].hits['electron-ipc'], 1, '註解行不計，程式行計 1 次');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('gpgpu-deps.test.js: OK（假資料 ' + '三種邊與違規 + 真實資料夾 ' + real.files.length + ' 檔，違規 ' + real.violations.length + ' 筆）');
