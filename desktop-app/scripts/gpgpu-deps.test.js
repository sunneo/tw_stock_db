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
  assert.ok(has(r.violations, (v) => v.from === 'gpu_fakes.js' && v.to === 'nn_ops.js'), '基礎層依賴運算層應違規');
  assert.ok(has(r.violations, (v) => v.from === 'cudaweb_umd.js' && v.to === 'qwen_chat.js' && v.type === 'umd'), '前端讀 client 全域應違規');
  assert.ok(!has(r.violations, (v) => v.from === 'mm_ops.js'), '運算層讀基礎層全域不應違規');
  assert.ok(!has(r.violations, (v) => v.from === 'nn_ops_test.js'), '測試檔不參與違規判定');
  assert.ok(!has(r.violations, (v) => v.type === 'inject'), '注入接線本身不視為違規（只記錄）');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// 3) 真實 gpu 資料夾：已知的違規必須被找到（若日後修掉，這裡要同步改）
const realDir = path.join(__dirname, '..', 'renderer', 'src', 'gpu');
const real = analyze(realDir);
const known = [
  ['gpu_fakes.js', 'nn_ops.js'],
  ['gpu_fakes.js', 'train_fused.js'],
  ['cudaweb_runtime.js', 'train_fused.js'],
];
for (const [from, to] of known) {
  assert.ok(real.violations.some((v) => v.from === from && v.to === to), '已知違規缺失：' + from + ' → ' + to);
}
assert.ok(real.files.length > 100, '檔案數異常：' + real.files.length);
assert.ok(real.externalEdges.some((x) => x.to.includes('studio/llm_full_data.js')), '應找到 gpu → studio 的跨資料夾 require');

console.log('gpgpu-deps.test.js: OK（假資料 ' + '三種邊與違規 + 真實資料夾 ' + real.files.length + ' 檔，違規 ' + real.violations.length + ' 筆）');
