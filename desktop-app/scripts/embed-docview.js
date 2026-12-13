#!/usr/bin/env node
// embed-docview.js — 把「文件檢視器」（pptx／docx 唯讀）的模組原樣嵌入 renderer/src/floating-assistant.js 的 DOCVIEW 標記區塊
// （瀏覽器載入的只有那一個檔，所以嵌入是必要的）。來源在 renderer/src/docview/。
// 用法：node scripts/embed-docview.js          （寫入）
//       node scripts/embed-docview.js --check  （只檢查是否同步，不一致就退出碼 1）
// 注意：docview_zip_node.js 只給 node 測試用，不嵌入。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// 順序有依賴：XML 解析 → 核心 → pptx／docx 讀取器 → 瀏覽器轉接（window.FaDocView）
const SRC_FILES = [
  'renderer/src/docview/docview_xml.js',
  'renderer/src/docview/docview_core.js',
  'renderer/src/docview/docview_target.js',
  'renderer/src/docview/docview_pptx.js',
  'renderer/src/docview/docview_docx.js',
  'renderer/src/docview/docview_host.js',
];
const TARGET = path.join(ROOT, 'renderer', 'src', 'floating-assistant.js');
const BEGIN = '// ==== DOCVIEW-BEGIN（由 scripts/embed-docview.js 從 renderer/src/docview 原樣嵌入，改來源後重跑）====';
const END = '// ==== DOCVIEW-END ====';
const ANCHOR = 'class FloatingAssistant';

function block() {
  const parts = SRC_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, ''));
  return BEGIN + '\n' + parts.join('\n\n') + '\n' + END;
}

function main() {
  const check = process.argv.includes('--check');
  const src = fs.readFileSync(TARGET, 'utf8');
  const b = src.indexOf('\r\n') >= 0 ? block().replace(/\r?\n/g, '\r\n') : block();
  const bi = src.indexOf(BEGIN), ei = src.indexOf(END);
  let next;
  if (bi >= 0 && ei > bi) {
    next = src.slice(0, bi) + b + src.slice(ei + END.length);
  } else {
    const n = src.split('\n' + ANCHOR + ' ').length - 1;
    if (n !== 1) throw new Error('找不到唯一的插入點 "' + ANCHOR + '"（找到 ' + n + ' 次）');
    next = src.replace('\n' + ANCHOR + ' ', () => '\n' + b + '\n' + ANCHOR + ' ');
  }
  if (check) {
    const ok = next === src;
    console.log(ok ? 'DOCVIEW 嵌入區塊與來源一致' : 'DOCVIEW 嵌入區塊與來源不一致（請跑 node scripts/embed-docview.js）');
    process.exit(ok ? 0 : 1);
  }
  if (next !== src) fs.writeFileSync(TARGET, next, 'utf8');
  console.log('已寫入 DOCVIEW 嵌入區塊（' + b.length + ' 字元）');
}

main();
