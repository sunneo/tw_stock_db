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

const HE = require('../host_env.js');
const STATUS_NAMES = {   // 伺服端錯誤碼名稱 → 數值（wine 的 server 錯誤名）。未列出的名稱會保留字串，比對時視為不一致（要補表，不默默略過）。
  OBJECT_NAME_EXISTS: 0x40000000,
  OBJECT_NAME_NOT_FOUND: 0xc0000034,
  NO_MORE_ENTRIES: 0x8000001a,
  PORT_NOT_SET: 0xc0000353,   // STATUS_PORT_NOT_SET
  TIMEOUT: 0x102,             // STATUS_TIMEOUT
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
// 以 exe 檔名找出「執行該 exe 的行程」的主執行緒：new_process 的 imagepath 以該檔名結尾 → 其回覆的 pid → 該 pid 的 init_first_thread 的 tid。
// （新的 wineserver 一啟動，wine 會先跑 wineboot --init，其後還可能有 winemenubuilder 等行程；「第一個 Nt 呼叫的執行緒」會抓到 wineboot，不是目標 exe。）
function findExeTid(lines, exe) {
  const want = exe.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const m = /^([0-9a-f]{4}): new_process\(.*imagepath=L"([^"]*)"/.exec(lines[i]);
    if (!m) continue;
    const base = m[2].split('\\').pop().toLowerCase();
    if (base !== want) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const r = /^([0-9a-f]{4}): new_process\(\) = 0 \{[^}]*pid=([0-9a-f]+)/.exec(lines[j]);
      if (!r || r[1] !== m[1]) continue;
      for (let k = j + 1; k < lines.length; k++) {
        const t = new RegExp('^([0-9a-f]{4}): init_first_thread\\(\\) = 0 \\{ pid=' + r[2] + ',').exec(lines[k]);
        if (t) return t[1];
      }
      break;
    }
  }
  // 一般情形（`wine foo.exe`）：foo.exe 由 wine 啟動器行程自己載入（根行程，init_first_thread 回 info_size=0），不經 new_process。
  // 此時以「第一個 create_file 打開該 exe 的執行緒」為主執行緒（wineboot 等行程在其前後各有自己的執行緒）。
  const re = new RegExp('^([0-9a-f]{4}): create_file\\(.*name=L"[^"]*\\\\\\\\' + exe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"', 'i');
  for (const ln of lines) { const m = re.exec(ln); if (m) return m[1]; }
  return null;
}

function parseNativeLog(text, { tid = null, exe = null } = {}) {
  const lines = text.split(/\r?\n/);
  // 主執行緒：指定 tid，否則依 exe 檔名找該行程的主執行緒，再不然取第一個 Nt Call 所在的執行緒
  let main = tid;
  if (main === null && exe) main = findExeTid(lines, exe);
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

function runNativeWine(wslExe, rawOut, { fresh = false, norelay = false } = {}) {
  // norelay：只開 +server（不開 +relay）。+relay 會讓 ntdll 在啟動時額外讀 Software\\Wine\\Debug（RelayInclude 等，relay 初始化），
  // 那一段伺服器請求只存在於「開了 relay 的原生行程」，我們這端沒有；要比對純 srv 層請求序列時用這個模式（軌跡內沒有 nt+／nt-）。
  const DBG = norelay ? '+server' : '+relay,+server';
  // wineserver 是常駐行程：server 的除錯輸出只在它「啟動時」的 WINEDEBUG 生效。先停掉舊的（-k 後 -w 等它結束）。
  // fresh（舊行為）：新的 wineserver 啟動後 wine 先跑 wineboot --init（成為根行程的子行程），其軌跡混在 exe 的軌跡之中。
  // 預設（booted）：自己以 +server 啟動常駐伺服器（-p -f，stderr 寫進同一個 log），先熱身跑一次 exe 讓 wineboot 完成，
  //   再正式跑一次；只取正式那次的輸出。對應「前綴已初始化」的情形（我們的前綴由宿主預先備好，不跑 wineboot）。
  const W = HE.INSTALL + '/bin';
  const head = `cd ${HE.HELLO_DIR} && export WINEPREFIX=${HE.PREFIX} && ${W}/wineserver -k 2>/dev/null; ${W}/wineserver -w 2>/dev/null; `;
  const tail = `; ${W}/wineserver -k 2>/dev/null; ${W}/wineserver -w 2>/dev/null`;
  let cmd;
  if (fresh) cmd = head + `LC_ALL=C LANG=C WINEDEBUG=${DBG} ${W}/wine ${wslExe} 2>&1` + tail;
  else {
    const log = '$(mktemp)';
    cmd = head + `L=${log}; : > $L; (WINEDEBUG=+server ${W}/wineserver -p -f 2>>$L &) ; sleep 1; ` +
      `LC_ALL=C LANG=C WINEDEBUG=-all ${W}/wine ${wslExe} >/dev/null 2>&1; N=$(stat -c %s $L); ` +
      `LC_ALL=C LANG=C WINEDEBUG=${DBG} ${W}/wine ${wslExe} >>$L 2>&1; tail -c +$((N+1)) $L; rm -f $L` + tail;
  }
  const raw = HE.sh(cmd, { login: true, maxBuffer: 1024 * 1024 * 1024 }).toString('utf8');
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
    else if (args[i] === '--fresh' || args[i] === '--norelay') continue;
    else pos.push(args[i]);
  }
  if (pos.length < 2) { console.error('用法：node tools/capture_native.js <WSL exe> <輸出.jsonl> [--max N] [--raw log] [--tid hex]'); process.exit(2); }
  const [wslExe, outFile] = pos;
  const text = runNativeWine(wslExe, raw, { fresh: args.includes('--fresh'), norelay: args.includes('--norelay') });
  const { tid: mainTid, events } = parseNativeLog(text, { tid, exe: path.basename(wslExe) });
  const cut = events.slice(0, max);
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, cut.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const nNt = events.filter((e) => e.layer === 'nt+').length, nSrv = events.filter((e) => e.layer === 'srv').length;
  console.log(`native tid=${mainTid} events=${events.length} (nt+ ${nNt}, srv ${nSrv}) wrote=${cut.length} -> ${outFile}`);
}

if (require.main === module) main();
module.exports = { parseNativeLog, parseStatus };
