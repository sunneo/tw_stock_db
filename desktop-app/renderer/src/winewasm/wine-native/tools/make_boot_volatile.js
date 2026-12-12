// 「前綴已啟動」的易失登錄快照：原生 wineboot --init 在 wineserver 執行期建立、但不存進 system.reg／user.reg 的鍵
// （例如 HKLM\System\ControlSet001\Control\ComputerName\ActiveComputerName、Hardware、Volatile Environment）。
// 做法：對「同一個前綴」以原生 wine 匯出整個 HKLM／HKCU（wine reg export，Windows .reg 格式），與前綴目錄中以 wine 格式存的
// system.reg／user.reg 比對，凡是只存在於「執行期」的鍵，寫成 wine 登錄格式的 boot_volatile_machine.reg／boot_volatile_user.reg。
// 我們的 wineserver（wsrv）在 init_registry 載入 system.reg／user.reg 之後讀入這兩個檔（見 unix_probe.js 的 registry.c 補丁），
// 使 wineboot 已完成時伺服端狀態與原生一致；不依賴任何固定名單，新增的易失鍵會自動帶進來。
//
// 用法：node tools/make_boot_volatile.js <prefix 目錄> <輸出目錄>
//   前置：<prefix>/system.reg、user.reg 為 wineboot 後的前綴；原生 wine 由 host_env.js 的 INSTALL／PREFIX 決定。
// 輸出目錄放 boot_volatile_*.reg，供宿主複製到 $TMPDIR/wineprefix/（與 system.reg 同處）。
'use strict';
const fs = require('fs');
const path = require('path');
const HE = require('../host_env.js');

function readReg(p) {   // Windows 匯出為 UTF-16LE（有 BOM）；wine 的前綴檔為 UTF-8
  const b = fs.readFileSync(p);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  return b.toString('utf8');
}
// wine 格式：[a\\b\\c] 時間 → 小寫、以單一反斜線分隔的鍵路徑集合
function wineKeys(text) {
  const set = new Set();
  for (const m of text.matchAll(/^\[(.*)\] \d+\s*$/gm)) set.add(m[1].replace(/\\\\/g, '\\').toLowerCase());
  return set;
}
// Windows 匯出：[HKEY_...\a\b] 後接值行（行尾 \ 為續行）
function winSections(text, rootName) {
  const out = []; let cur = null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[(.*)\]$/.exec(lines[i]);
    if (m) {
      const p = m[1];
      if (p === rootName) { cur = null; continue; }
      if (!p.startsWith(rootName + '\\')) { cur = null; continue; }
      cur = { key: p.slice(rootName.length + 1), values: [] }; out.push(cur); continue;
    }
    if (cur && lines[i].trim() !== '') {
      let v = lines[i];
      while (v.endsWith('\\') && i + 1 < lines.length) v += '\n' + lines[++i];   // 續行保持原樣
      cur.values.push(v);
    }
  }
  return out;
}
function toWine(sections, have, stamp) {
  const parts = [];
  for (const s of sections) {
    // CurrentControlSet 是 ControlSet001 的符號連結：同一份內容會在兩處匯出；只留真實路徑 ControlSet001
    if (/^system\\currentcontrolset(\\|$)/i.test(s.key)) continue;
    if (have.has(s.key.toLowerCase())) continue;
    parts.push('[' + s.key.replace(/\\/g, '\\\\') + '] ' + stamp.unix + '\n#time=' + stamp.ft + '\n' + s.values.join('\n') + (s.values.length ? '\n' : '') + '\n');
  }
  return parts;
}

function main() {
  const [prefix, outDir] = process.argv.slice(2);
  if (!prefix || !outDir) { console.error('用法：node tools/make_boot_volatile.js <prefix 目錄> <輸出目錄>'); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'bootvol-'));
  const W = HE.INSTALL + '/bin', P = HE.toShellPath(prefix);
  const tmpS = HE.toShellPath(tmp);
  // 啟動常駐伺服器 → 匯出 → 關閉
  HE.sh(`export WINEPREFIX='${P}' WINEDEBUG=-all; ${W}/wineserver -k 2>/dev/null; (${W}/wineserver -p >/dev/null 2>&1); sleep 1; ` +
        `${W}/wine reg export HKLM '${tmpS}/hklm.reg' /y >/dev/null 2>&1; ${W}/wine reg export HKCU '${tmpS}/hkcu.reg' /y >/dev/null 2>&1; ` +
        `${W}/wineserver -k 2>/dev/null; ${W}/wineserver -w 2>/dev/null`, { login: true });
  const stamp = { unix: Math.floor(Date.now() / 1000), ft: '1dd8a52cbb7050c' };
  const jobs = [
    ['hklm.reg', 'system.reg', 'HKEY_LOCAL_MACHINE', 'boot_volatile_machine.reg', 'Machine'],
    ['hkcu.reg', 'user.reg', 'HKEY_CURRENT_USER', 'boot_volatile_user.reg', 'User\\\\<sid>（HKCU）'],
  ];
  for (const [liveName, savedName, root, outName, rel] of jobs) {
    const live = readReg(path.join(tmp, liveName));
    const saved = readReg(path.join(prefix, savedName));
    const have = wineKeys(saved);
    const parts = toWine(winSections(live, root), have, stamp);
    const body = 'WINE REGISTRY Version 2\n;; boot-time volatile keys (wineboot) relative to REGISTRY\\\\' + rel + '\n\n#arch=win32\n\n' + parts.join('');
    fs.writeFileSync(path.join(outDir, outName), body);
    console.log(outName + ': ' + parts.length + ' 個執行期鍵（不在 ' + savedName + '）');
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (require.main === module) main();
