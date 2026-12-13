#!/usr/bin/env node
// embed-video-report.js — 把「影片報告」的純函式模組（renderer/src/media/video_report_batch_core.js、video_report_fap_core.js）
// 原樣嵌入 renderer/src/floating-assistant.js 的 VIDEO-REPORT 標記區塊（瀏覽器載入的只有那一個檔）。
// 用法：node scripts/embed-video-report.js        （寫入）
//       node scripts/embed-video-report.js --check （只檢查是否同步，不一致就退出碼 1；測試用）
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
// 順序有依賴：video_report_core（關鍵影格與逐字稿分配，內建後端用）最先；inapp_run 依賴 inapp_core；
// 內建後端的三種產生器（inapp_render）獨立。
const SRC_FILES = [
  'renderer/video-report/video_report_core.js',
  'renderer/src/media/video_report_layout_core.js',
  'renderer/src/media/video_report_batch_core.js',
  'renderer/src/media/video_report_fap_core.js',
  'renderer/src/media/video_report_inapp_core.js',
  'renderer/src/media/video_report_inapp_run.js',
  'renderer/src/media/video_report_docgen_host.js',
  'renderer/src/docgen/docgen_office.js',
  'renderer/src/media/video_report_inapp_render.js',
  // 影片教材（/media-video-material）：PDF 量字寬模組、頁面純邏輯、流程（依賴注入）
  'renderer/src/media/video_material_pdf.js',
  'renderer/src/media/video_material_core.js',
  'renderer/src/media/video_material_pages.js',
  'renderer/src/media/video_material_run.js',
];
const TARGET = path.join(ROOT, 'renderer', 'src', 'floating-assistant.js');
const BEGIN = '// ==== VIDEO-REPORT-BEGIN（由 scripts/embed-video-report.js 從 renderer/src/media 原樣嵌入，改來源後重跑）====';
const END = '// ==== VIDEO-REPORT-END ====';
const ANCHOR = 'class FloatingAssistant';

function block() {
  const parts = SRC_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n').replace(/\n+$/, ''));
  return BEGIN + '\n' + parts.join('\n\n') + '\n' + END;
}

function main() {
  const check = process.argv.includes('--check');
  const src = fs.readFileSync(TARGET, 'utf8');
  // 目標檔是 CRLF 的話，嵌入的區塊也要用 CRLF，才不會行尾混用
  const b = src.indexOf('\r\n') >= 0 ? block().replace(/\r?\n/g, '\r\n') : block();
  const bi = src.indexOf(BEGIN), ei = src.indexOf(END);
  let next;
  if (bi >= 0 && ei > bi) {
    next = src.slice(0, bi) + b + src.slice(ei + END.length);
  } else {
    const n = src.split('\n' + ANCHOR + ' ').length - 1;
    if (n !== 1) throw new Error('找不到唯一的插入點 "' + ANCHOR + '"（找到 ' + n + ' 次）');
    next = src.replace('\n' + ANCHOR + ' ', '\n' + b + '\n' + ANCHOR + ' ');
  }
  if (check) {
    const ok = next === src;
    console.log(ok ? 'VIDEO-REPORT 嵌入區塊與來源一致' : 'VIDEO-REPORT 嵌入區塊與來源不一致（請跑 node scripts/embed-video-report.js）');
    process.exit(ok ? 0 : 1);
  }
  if (next !== src) fs.writeFileSync(TARGET, next, 'utf8');
  console.log('已寫入 VIDEO-REPORT 嵌入區塊（' + b.length + ' 字元）');
}

main();
