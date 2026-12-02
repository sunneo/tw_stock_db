'use strict';
// windowsHide 掃描器（給 scripts/windowshide-scan.test.js 用）。
// 找出所有「啟動外部程式」的呼叫：spawn／spawnSync／execFile／execFileSync／fork；每一處都要在同一個呼叫的選項裡寫 windowsHide: true。
// 字串掃描（不是完整語法分析）：括號配對會略過字串與行註解；選項若是變數而不是行內物件，一律視為違規。
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'ai-temp', 'vendor', '.git', 'web-lazy']);
// 生成物（floating-assistant 系列）與掃描器自己（內含模式文字）不掃
const SKIP_FILES = /(\.min\.js$|^floating-assistant\.js$|^floating-assistant-fork\.js$|^windowshide-scan(\.test)?\.js$)/;
// 呼叫名稱：前面不是識別字元（允許 .，例如 cp.spawn、child_process.execFile）
const CALL_RE = /(?<![\w$])(spawn|spawnSync|execFile|execFileSync|fork)\s*\(/g;

function listSourceFiles(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) listSourceFiles(path.join(dir, e.name), out); continue; }
    if (!e.isFile() || !e.name.endsWith('.js') || SKIP_FILES.test(e.name)) continue;
    out.push(path.join(dir, e.name));
  }
  return out;
}

// 從 open 括號往後找配對的右括號，略過字串與行註解（粗略但夠用）。
function callText(src, openIdx) {
  let depth = 0, q = null;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '\\') { i++; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return src.slice(openIdx, i + 1); }
  }
  return src.slice(openIdx, Math.min(src.length, openIdx + 400));
}

// 回傳 ["相對路徑:行號 呼叫名(…) 缺少行內 windowsHide: true", ...]
// 把字串、樣板字串與註解換成空白（長度與換行不變），讓呼叫比對與括號配對只看程式碼。
function mask(src) {
  const out = src.split('');
  let i = 0, st = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (st === null) {
      if (c === '/' && n === '/') { st = 'line'; out[i] = out[i + 1] = ' '; i += 2; continue; }
      if (c === '/' && n === '*') { st = 'block'; out[i] = out[i + 1] = ' '; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { st = c; out[i] = ' '; i++; continue; }
      i++; continue;
    }
    if (st === 'line') { if (c === '\n') st = null; else out[i] = ' '; i++; continue; }
    if (st === 'block') {
      if (c === '*' && n === '/') { out[i] = out[i + 1] = ' '; st = null; i += 2; continue; }
      if (c !== '\n') out[i] = ' ';
      i++; continue;
    }
    if (c === '\\') { out[i] = ' '; if (i + 1 < src.length && src[i + 1] !== '\n') out[i + 1] = ' '; i += 2; continue; }
    if (c === st) { out[i] = ' '; st = null; i++; continue; }
    if (c !== '\n') out[i] = ' ';
    i++;
  }
  return out.join('');
}

function findViolations(files) {
  const bad = [];
  for (const f of files) {
    const src = mask(fs.readFileSync(f, 'utf8'));
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    CALL_RE.lastIndex = 0;
    let m;
    while ((m = CALL_RE.exec(src))) {
      const openIdx = m.index + m[0].length - 1;
      const text = callText(src, openIdx);
      if (!/windowsHide\s*:\s*true\b/.test(text)) {
        const line = src.slice(0, m.index).split('\n').length;
        bad.push(rel + ':' + line + ' ' + m[1] + '(…) 缺少行內 windowsHide: true');
      }
    }
  }
  return bad;
}

module.exports = { ROOT, listSourceFiles, findViolations, callText, mask };
