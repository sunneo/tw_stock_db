// 原生參考軌跡：在 WSL 的原生 Wine 10.0 執行一個 PE 檔（WINEDEBUG=+relay,+server），把 relay／server 文字輸出
// 解析成與 trace.js 相同格式的 JSONL（nt+／nt-／srv），供 tools/align.js 與我們這端的軌跡逐事件比對。
//
// 用法（在 wine-native 目錄執行）：
//   node tools/capture_native.js <WSL 內的 exe 路徑> <輸出.jsonl> [--max N] [--raw <原始log路徑 (Windows)>]
// 例：node tools/capture_native.js /home/user/wine-m0/m0.exe tools/golden/m0.native.jsonl --max 400
//
// 規則：
//   - 只取「執行 exe 的主執行緒」（第一個 Call ntdll.Nt* 所在的執行緒），不混入 wineserver 啟動或其他執行緒。
//   - nt+ 只記 ntdll 的 Nt 匯出（relay 的 Call 行）；Rtl／Ldr 等內部呼叫不記（我們這端也不記）。
//   - srv 只記主執行緒的 wineserver 請求完成（reply 行）；reply 的錯誤碼名稱對應到數值（見 STATUS_NAMES）。
//   - 不返回的呼叫（NtTerminateProcess、NtContinue）沒有 Ret 行，nt- 的 status 為 null。
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DISTRO = 'Ubuntu-22.04';
const STATUS_NAMES = {   // 伺服端錯誤碼名稱 → 數值（wine 的 server 錯誤名）。未列出的名稱會保留字串，比對時視為不一致（要補表，不默默略過）。
  OBJECT_NAME_EXISTS: 0x40000000,
  OBJECT_NAME_NOT_FOUND: 0xc0000034,
  NO_MORE_ENTRIES: 0x8000001a,
  SUCCESS: 0,
};

const reNtCall = /^([0-9a-f]{4}):Call ntdll\.(Nt\w+)\(([0-9a-fA-F,]*)\) ret=/;
const reNtRet = /^([0-9a-f]{4}):Ret  ntdll\.(Nt\w+)\(.*?\) retval=([0-9a-fA-F]+)/;
const reSrvReply = /^([0-9a-f]{4}): (\w+)\([^)]*\) = (\S+)/;

function parseStatus(s) {
  if (/^[0-9a-fA-F]+$/.test(s)) return parseInt(s, 16) >>> 0;
  if (Object.prototype.hasOwnProperty.call(STATUS_NAMES, s)) return STATUS_NAMES[s];
  return 'name:' + s;
}

// 解析原生 log 文字 → 事件陣列（主執行緒）
function parseNativeLog(text, { tid = null } = {}) {
  const lines = text.split(/\r?\n/);
  // 主執行緒：第一個 Nt Call 所在的執行緒（或指定 tid）
  let main = tid;
  if (main === null) {
    for (const ln of lines) { const m = reNtCall.exec(ln); if (m) { main = m[1]; break; } }
  }
  if (main === null) throw new Error('原生 log 中找不到任何 ntdll Nt 呼叫（確認 WINEDEBUG=+relay 有生效）');
  const out = [];
  for (const ln of lines) {
    let m;
    if ((m = reNtCall.exec(ln))) {
      if (m[1] !== main) continue;
      const args = m[3] === '' ? [] : m[3].split(',').map((h) => parseInt(h, 16) >>> 0);
      out.push({ layer: 'nt+', name: m[2], args });
    } else if ((m = reNtRet.exec(ln))) {
      if (m[1] !== main) continue;
      out.push({ layer: 'nt-', name: m[2], status: parseInt(m[3], 16) >>> 0 });
    } else if ((m = reSrvReply.exec(ln))) {
      if (m[1] !== main) continue;
      out.push({ layer: 'srv', name: m[2], status: parseStatus(m[3]) });
    }
  }
  // 沒有返回的 nt+：補上 nt-（status null），與我們這端的約定一致
  const fixed = [];
  for (let i = 0; i < out.length; i++) {
    fixed.push(out[i]);
    if (out[i].layer === 'nt+') {
      const next = out[i + 1];
      if (!next || next.layer !== 'nt-' || next.name !== out[i].name) fixed.push({ layer: 'nt-', name: out[i].name, status: null });
    }
  }
  return { tid: main, events: fixed };
}

function runNativeWine(wslExe, rawOut) {
  // wineserver 是常駐行程：server 的除錯輸出只在它「啟動時」的 WINEDEBUG 生效。先停掉舊的（-k 後 -w 等它結束），
  // 讓這次執行重新以 +server 啟動，否則 srv 行會消失（2026-12-12 實測）。
  const W = '/home/user/wine-install/bin';
  const cmd = `cd /home/user && ${W}/wineserver -k 2>/dev/null; ${W}/wineserver -w 2>/dev/null; ` +
    `WINEDEBUG=+relay,+server ${W}/wine ${wslExe} 2>&1; ${W}/wineserver -k 2>/dev/null; ${W}/wineserver -w 2>/dev/null`;
  const raw = execFileSync('wsl', ['-d', DISTRO, '--', 'bash', '-lc', cmd], { maxBuffer: 1024 * 1024 * 1024 }).toString('utf8');
  if (rawOut) fs.writeFileSync(rawOut, raw);
  return raw;
}

function main() {
  const args = process.argv.slice(2);
  const pos = [];
  let max = Infinity, raw = null, tid = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max') max = parseInt(args[++i], 10);
    else if (args[i] === '--raw') raw = args[++i];
    else if (args[i] === '--tid') tid = args[++i];
    else pos.push(args[i]);
  }
  if (pos.length < 2) { console.error('用法：node tools/capture_native.js <WSL exe> <輸出.jsonl> [--max N] [--raw log] [--tid hex]'); process.exit(2); }
  const [wslExe, outFile] = pos;
  const text = runNativeWine(wslExe, raw);
  const { tid: mainTid, events } = parseNativeLog(text, { tid });
  const cut = events.slice(0, max);
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, cut.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const nNt = events.filter((e) => e.layer === 'nt+').length, nSrv = events.filter((e) => e.layer === 'srv').length;
  console.log(`native tid=${mainTid} events=${events.length} (nt+ ${nNt}, srv ${nSrv}) wrote=${cut.length} -> ${outFile}`);
}

if (require.main === module) main();
module.exports = { parseNativeLog, parseStatus };
