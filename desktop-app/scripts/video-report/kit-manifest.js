// kit-manifest.js — 遠端執行套件要帶的檔案清單，以及「require 關係是否都帶齊」的檢查。
// 清單的路徑都是相對於 desktop-app/ 的位置；複製時保持相對位置，遠端的套件資料夾裡就是同樣的結構。
// make-remote-kit.js 與單元測試共用這一份清單，不要各自抄一份。
'use strict';
const path = require('path');

// 執行用的 JavaScript（會被 require）
const KIT_CODE = [
  'scripts/video-report.js',
  'scripts/video-report/doctor.js',
  'renderer/video-report/pipeline.js',
  'renderer/video-report/video_report_core.js',
  'renderer/src/media/video_report_batch_core.js',
];

// 資料檔：Python 腳本與套件需求（不會被 require，但 pipeline 會用 python 執行）
const KIT_DATA = [
  'scripts/video-report/requirements.txt',
  'renderer/video-report/transcribe.py',
  'renderer/video-report/build_report.py',
];

// 套件專用的說明與啟動腳本：來源在 scripts/video-report/kit/，複製時改名
const KIT_DOCS = [
  { src: 'scripts/video-report/kit/README.md', dst: 'README.md' },
  { src: 'scripts/video-report/kit/run-batch.ps1', dst: 'run-batch.ps1' },
];

// 回傳 [{src, dst}]，dst 是套件裡的相對路徑（用 / 分隔）
function kitFiles() {
  const same = KIT_CODE.concat(KIT_DATA).map((p) => ({ src: p, dst: p }));
  return same.concat(KIT_DOCS);
}

// 檢查：清單裡每個 .js 檔 require 到的相對路徑，是否都在清單裡（有無副檔名、或 index.js 都算）。
// dstFiles: 套件裡的檔案路徑陣列；readText(dst) 回傳該檔的文字。
// 回傳 [{from, spec}]（缺的），空陣列代表齊全。
function findMissingRequires(dstFiles, readText) {
  const have = new Set(dstFiles.map((p) => p.split(path.sep).join('/')));
  const missing = [];
  const re = /require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g;
  for (const from of dstFiles) {
    if (!from.endsWith('.js')) continue;
    const text = String(readText(from));
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) {
      const spec = m[1];
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
      const candidates = [base, base + '.js', base + '/index.js'];
      if (!candidates.some((c) => have.has(c))) missing.push({ from: from, spec: spec });
    }
  }
  return missing;
}

module.exports = { KIT_CODE, KIT_DATA, KIT_DOCS, kitFiles, findMissingRequires };
