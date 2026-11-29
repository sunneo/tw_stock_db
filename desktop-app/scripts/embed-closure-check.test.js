// embed-closure-check.js 的測試：
// (1) 假區塊：缺模組時會報錯、齊全時不報錯、gpu_core 特例、req 入口缺少也會報錯
// (2) 真實產物：renderer/src/floating-assistant.js 的每個 FA_*_SRC 區塊都必須通過（與建置閘門同一個檢查）
// 用法：node scripts/embed-closure-check.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { checkEmbeddedClosures, extractBlocks } = require('./embed-closure-check.js');

// 用 JSON 字面量包成 `const FA_X = "...";`，與 embed-code-ui.js 的 lit() 相同形式
const block = (name, body) => 'const ' + name + ' = ' + JSON.stringify(body) + ';\n';
const mod = (n, code) => 'MODS["' + n + '"] = function (module, exports, require) {\n' + code + '\n};\n';

// (1a) 缺模組：nn_ops 會 require ../core/mm_geom.js，但區塊裡沒有 mm_geom → 必須報錯
{
  const src = block('FA_BAD_SRC', 'const MODS = {};\n' + mod('nn_ops', "const MMG = require('../core/mm_geom.js');") + "return req('nn_ops');");
  const r = checkEmbeddedClosures(src);
  assert.strictEqual(r.blocks, 1);
  assert.ok(r.problems.some((p) => p.includes('mm_geom')), '缺 mm_geom 應報錯：' + JSON.stringify(r.problems));
}

// (1b) 齊全：同一區塊加上 mm_geom → 不報錯
{
  const src = block('FA_OK_SRC', 'const MODS = {};\n' + mod('nn_ops', "const MMG = require('../core/mm_geom.js');") + mod('mm_geom', 'module.exports = {};') + "return req('nn_ops');");
  const r = checkEmbeddedClosures(src);
  assert.deepStrictEqual(r.problems, [], '齊全時不應報錯：' + JSON.stringify(r.problems));
}

// (1c) gpu_core 是 req 墊片的特例，不算缺
{
  const src = block('FA_CORE_SRC', 'const MODS = {};\n' + mod('qwen_gpu', "const C = require('./gpu_core.js');") + "return req('qwen_gpu');");
  assert.deepStrictEqual(checkEmbeddedClosures(src).problems, [], 'gpu_core 特例應通過');
}

// (1d) 入口 req('x') 指向不存在的模組 → 報錯
{
  const src = block('FA_ENTRY_SRC', 'const MODS = {};\n' + mod('a', 'module.exports = 1;') + "return req('missing_entry');");
  const r = checkEmbeddedClosures(src);
  assert.ok(r.problems.some((p) => p.includes('missing_entry')), '入口缺失應報錯');
}

// (1e) 純資料區塊（沒有 MODS）不做檢查
{
  const src = block('FA_DATA_JSON', '{"a":1}') + block('FA_TEXT', "require('./x.js')");
  assert.deepStrictEqual(checkEmbeddedClosures(src).problems, []);
  assert.strictEqual(extractBlocks(src).length, 2);
}

// (2) 真實產物：每個區塊都要通過（建置閘門也是同一個檢查）
{
  const real = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'src', 'floating-assistant.js'), 'utf8');
  const r = checkEmbeddedClosures(real);
  assert.ok(r.blocks > 0, '應找到 FA_*_SRC 區塊');
  assert.deepStrictEqual(r.problems, [], '真實產物的嵌入閉包不完整：\n' + r.problems.join('\n'));
  console.log('真實產物：' + r.blocks + ' 個 FA_*_SRC 區塊，全部通過');
}

console.log('embed-closure-check.test.js: OK（假區塊 5 項＋真實產物）');
