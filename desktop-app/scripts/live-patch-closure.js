'use strict';
// 主行程模組的 require 閉包（給 build-assistant.js 與 scripts/live-patch-closure.test.js 共用）。
//
// 為什麼要這個：熱更新只認「扁平檔名」的主行程模組（main.js 的 LIVE_PATCH_MAIN_FILES、main-ext.js 的 healMissingModules
// 都用 /^[\w.-]+\.js$/），而且打包只包 build.files 裡的檔案。v629 事故：training-service/ipc.js 是子目錄，建置的掃描
// 不認斜線，沒進允許清單；已安裝的 app 收到新 main-ext.js 後 require 失敗，IPC 完全沒有處理器。
//
// 這裡做兩件事：
//   1. walkRequireClosure：從入口順著所有相對 require（有無 .js、子目錄、index.js）一路找到的 .js 檔（都是相對 root 的 posix 路徑）。
//   2. checkClosure：閉包裡每個檔案都必須（a）是扁平檔名（熱更新載入器認得），（b）被 package.json build.files 涵蓋（否則舊安裝只能靠熱更新補，而且補不到）。
//      不合就回傳問題清單，建置時整個失敗、列出檔名。
const fs = require('fs');
const path = require('path');

const FLAT_RE = /^[\w.-]+\.js$/;   // 熱更新載入器與缺模組補回認得的檔名格式
const REQ_RE = /require\(\s*["'](\.\.?\/[^"'\n]+)["']\s*\)/g;
const JOIN_RE = /join\(\s*__dirname\s*,\s*["']([^"'\n]+\.js)["']\s*\)/g;   // 子行程腳本寫法：join(__dirname, "x.js")

// renderer/src/** 不打包（package.json build.files），只當開發時的退路（例如 judge-runner.js 的 try 退回 renderer/src/recipe/judge_core.js，
// 正式版一律用根目錄的 judge-core.js 副本）。所以走訪時不跟進 renderer/src/，避免把開發退路誤判成主行程相依。
function resolveCandidates(fromRel, spec) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  if (base.startsWith('..') || base.startsWith('renderer/src/')) return [];
  return /\.js$/.test(base) ? [base] : [base + '.js', base + '/index.js'];
}

function walkRequireClosure(root, entries) {
  const seen = new Set();
  const queue = entries.slice();
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    let src = '';
    try { src = fs.readFileSync(path.join(root, f), 'utf8'); } catch (_) { continue; }
    let m;
    REQ_RE.lastIndex = 0;
    while ((m = REQ_RE.exec(src))) {
      const hit = resolveCandidates(f, m[1]).find((c) => fs.existsSync(path.join(root, c)));
      if (hit) queue.push(hit);
    }
    JOIN_RE.lastIndex = 0;
    while ((m = JOIN_RE.exec(src))) {
      const rel = path.posix.normalize(m[1]);
      if (!rel.startsWith('..') && fs.existsSync(path.join(root, rel))) queue.push(rel);
    }
  }
  return [...seen].sort();
}

// glob（只支援 * ** 與前綴 !）→ 正則；路徑用 posix 斜線。
function globToRe(g) {
  let s = g.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  s = s.replace(/\*\*\//g, '(?:.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*');
  return new RegExp('^' + s + '$');
}

function coveredBy(rel, patterns) {
  let ok = false;
  for (const p of patterns) {
    if (p.startsWith('!')) { if (globToRe(p.slice(1)).test(rel)) return false; }
    else if (globToRe(p).test(rel)) ok = true;
  }
  return ok;
}

// 回傳問題清單（空陣列＝通過）。packagePatterns＝package.json 的 build.files。
function checkClosure(closure, packagePatterns) {
  const problems = [];
  for (const rel of closure) {
    if (!FLAT_RE.test(rel)) problems.push(rel + '：子目錄模組，熱更新載入器只認扁平檔名（請改放根目錄）');
    else if (!coveredBy(rel, packagePatterns || [])) problems.push(rel + '：沒有被 package.json build.files 涵蓋（安裝包不會帶）');
  }
  return problems;
}

module.exports = { walkRequireClosure, checkClosure, coveredBy, globToRe, FLAT_RE };
