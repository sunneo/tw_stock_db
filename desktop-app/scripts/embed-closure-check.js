'use strict';
// 嵌入區塊的閉包檢查：對 renderer/src/floating-assistant.js 裡每個 FA_*_SRC 字串，
// 確認其中所有 MODS 模組內的 require('…') 與 req('…') 都能在同一區塊內解析（或是已知的特例）。
// 缺一個就丟錯 → 建置失敗（不再靜默通過）。
// 用法：require('./embed-closure-check.js').checkEmbeddedClosures(src) → { blocks, problems }
//       node scripts/embed-closure-check.js  （檢查目前的 renderer/src/floating-assistant.js）
const fs = require('fs');
const path = require('path');

// 區塊內可以不靠 MODS 解析的名字：gpu_core 由 req 墊片特例處理；其餘由嵌入的前置來源（prependFile）提供
const SPECIAL = new Set(['gpu_core']);

// 從 renderer/src/floating-assistant.js 取出所有 `const FA_X = "…";`（JSON 字串字面量）
function extractBlocks(src) {
  const out = [];
  const re = /^const (FA_[A-Z0-9_]+) = ("(?:[^"\\\n]|\\.)*");/gm;
  let m;
  while ((m = re.exec(src))) {
    let text;
    try { text = JSON.parse(m[2]); } catch (e) { throw new Error('無法解析 ' + m[1] + ' 的字串字面量：' + e.message); }
    out.push({ name: m[1], text });
  }
  return out;
}

// 只對含 MODS 的區塊做閉包檢查（純資料 JSON 區塊不算）
function checkBlock(block) {
  const problems = [];
  const defined = new Set();
  for (const m of block.text.matchAll(/MODS\["([\w-]+)"\] = function/g)) defined.add(m[1]);
  if (defined.size === 0) return problems;
  // 模組內 require('./x.js') / require('../core/x.js')：取檔名當模組名（與 req 墊片的正規化一致）
  for (const m of block.text.matchAll(/require\(['"](?:\.\.?\/)+(?:[\w-]+\/)*([\w-]+)\.js['"]\)/g)) {
    const n = m[1];
    if (!defined.has(n) && !SPECIAL.has(n)) problems.push('require ' + m[0] + ' → 模組 ' + n + ' 不在區塊內');
  }
  // 區塊尾端的 req('x')（入口）同樣必須解析
  for (const m of block.text.matchAll(/req\(['"]([\w-]+)['"]\)/g)) {
    const n = m[1];
    if (!defined.has(n) && !SPECIAL.has(n)) problems.push('req(\'' + n + '\') → 模組 ' + n + ' 不在區塊內');
  }
  return problems;
}

function checkEmbeddedClosures(src) {
  const blocks = extractBlocks(src);
  const problems = [];
  for (const b of blocks) {
    for (const p of checkBlock(b)) problems.push(b.name + '：' + p);
  }
  return { blocks: blocks.length, problems };
}

module.exports = { checkEmbeddedClosures, extractBlocks, checkBlock };

if (require.main === module) {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'renderer', 'src', 'floating-assistant.js'), 'utf8');
  const r = checkEmbeddedClosures(src);
  if (r.problems.length) {
    console.error('嵌入閉包檢查失敗（' + r.problems.length + ' 項）：\n' + r.problems.slice(0, 30).join('\n'));
    process.exit(1);
  }
  console.log('嵌入閉包檢查通過：' + r.blocks + ' 個 FA_*_SRC 字串，所有 require 都能解析');
}
