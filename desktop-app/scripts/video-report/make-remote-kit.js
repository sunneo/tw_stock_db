#!/usr/bin/env node
// make-remote-kit.js — 把「影片報告」的遠端執行套件複製到一個新資料夾（保持相對位置，不帶 repo 其他檔案）。
// 用法：node scripts/video-report/make-remote-kit.js --out <資料夾> [--force]
// 清單與 require 檢查見 kit-manifest.js（與單元測試共用）。
'use strict';
const fs = require('fs');
const path = require('path');
const manifest = require('./kit-manifest.js');

const DESKTOP_ROOT = path.resolve(__dirname, '..', '..');

function valueOf(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : null;
}

function isNonEmptyDir(dir) {
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length > 0;
}

// 回傳 {ok, problems:[], copied:[{dst,size}]}；有問題就不寫任何檔案
function makeKit(outDir, opts) {
  const o = opts || {};
  const problems = [];
  const files = manifest.kitFiles();
  for (const f of files) {
    if (!fs.existsSync(path.join(DESKTOP_ROOT, f.src))) problems.push('來源檔不存在：' + f.src);
  }
  if (problems.length) return { ok: false, problems: problems, copied: [] };

  const missing = manifest.findMissingRequires(files.map((f) => f.dst), (dst) => {
    const hit = files.find((f) => f.dst === dst);
    return fs.readFileSync(path.join(DESKTOP_ROOT, hit.src), 'utf8');
  });
  for (const m of missing) problems.push('清單缺檔：' + m.from + ' 要 require「' + m.spec + '」，但套件沒有帶它');
  if (problems.length) return { ok: false, problems: problems, copied: [] };

  if (isNonEmptyDir(outDir) && !o.force) {
    return { ok: false, problems: ['輸出資料夾已有內容：' + outDir + '（加 --force 才會覆寫）'], copied: [] };
  }
  const copied = [];
  for (const f of files) {
    const dest = path.join(outDir, f.dst);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(DESKTOP_ROOT, f.src), dest);
    copied.push({ dst: f.dst, size: fs.statSync(dest).size });
  }
  const list = copied.map((c) => c.dst + '\t' + c.size + ' bytes').join('\n') + '\n';
  fs.writeFileSync(path.join(outDir, 'KIT-FILES.txt'), '本套件檔案清單（相對路徑 \t 大小）：\n' + list, 'utf8');
  return { ok: true, problems: [], copied: copied };
}

function main() {
  const args = process.argv.slice(2);
  const out = valueOf(args, '--out');
  if (!out) {
    console.error('用法：node scripts/video-report/make-remote-kit.js --out <資料夾> [--force]');
    process.exitCode = 2;
    return;
  }
  const res = makeKit(path.resolve(out), { force: args.indexOf('--force') >= 0 });
  if (!res.ok) {
    console.error('套件沒有產生：\n  ' + res.problems.join('\n  '));
    process.exitCode = 1;
    return;
  }
  console.log('已產生遠端套件：' + path.resolve(out));
  res.copied.forEach((c) => console.log('  ' + c.dst + '（' + c.size + ' bytes）'));
}

if (require.main === module) main();

module.exports = { makeKit: makeKit };
