// ABI 佈局守衛（回歸測試）：比對 PE 側（i686 mingw）與 Unix 側（clang wasm32）對跨邊界結構的 sizeof／offsetof。
// 參考＝PE 側 i386 佈局（不一致以它為準）。不一致即列出並以非零結束。
// 用法：node abi_layout_test.js
// 依賴：WSL Ubuntu-22.04 的 i686-w64-mingw32-gcc 與 Wine 原始碼（見 WINE_SRC）；受測側透過 unix_probe.js 的 ABI=1 模式。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HE = require('./host_env.js');
const WINE_SRC = process.env.WINE_SRC || '//wsl.localhost/Ubuntu-22.04/home/user/wine-full/wine-10.0';
// 原生側（bash）看到的 Wine 原始碼路徑與 mingw 建置標頭（Linux：WINE_SRC／WINE_BUILD；Windows：WSL 預設）
const NSRC = HE.IS_WIN ? '/home/user/wine-full/wine-10.0' : WINE_SRC;
const NBUILD_INC = HE.BUILD + '/include';
// 在原生環境（Windows 走 WSL，Linux 直接 bash）跑一行指令，回傳 spawnSync 形狀的結果
function nativeRun(cmd) {
  const a = HE.IS_WIN ? ['wsl', ['-d', 'Ubuntu-22.04', '--', 'bash', '-c', cmd]] : ['bash', ['-c', cmd]];
  return spawnSync(a[0], a[1], { encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
}
const HERE = __dirname;
const TMP = os.tmpdir();

// 1) 協定標頭的替代：server_protocol.h 內含 ntuser.h（Wine 內部標頭，不可獨立編譯）；
//    以 ntuser.h 中 struct hid_input 的定義取代該 #include（只替換這一處，其餘逐字保留）。
function makeProtoShim() {
  const proto = fs.readFileSync(path.join(WINE_SRC, 'include/wine/server_protocol.h'), 'utf8');
  const ntuser = fs.readFileSync(path.join(WINE_SRC, 'include/ntuser.h'), 'utf8');
  const m = ntuser.match(/^struct hid_input\r?\n\{[\s\S]*?\n\};/m);
  if (!m) throw new Error('找不到 struct hid_input（ntuser.h 結構已變）');
  const out = proto.replace(/^#include <ntuser\.h>.*$/m, m[0]);
  if (out === proto) throw new Error('server_protocol.h 中找不到 #include <ntuser.h>');
  const dir = path.join(TMP, 'abishim', 'wine');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'server_protocol.h'), out);
  return path.join(TMP, 'abishim');
}

// 2) 解析：PE 側（gas）：`_name:` 後的第一個 `.long N`；受測側（LLVM IR）：`@name = ... constant i32 N`
function parsePE(text) {
  const r = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    // PE（COFF）標籤帶前導底線 `_abi_…`；ELF（Linux）不帶，兩者都接受
    const m = lines[i].match(/^_?(abi_\w+):\s*$/);
    if (!m) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const v = lines[j].match(/^\s*\.long\s+(-?\d+)/);
      if (v) { r.set(m[1], Number(v[1])); break; }
      // gcc 對值為 0 的常數輸出 `.space N`（N 為 4）：值即 0
      if (/^\s*\.space\s+4\s*$/.test(lines[j])) { r.set(m[1], 0); break; }
      if (/^_?abi_\w+:/.test(lines[j].trim())) break;
    }
  }
  return r;
}
function parseWasm(text) {
  const r = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^@(abi_\w+) = .*constant i32 (\d+)/);
    if (m) r.set(m[1], Number(m[2]));
  }
  return r;
}

function wslPath(winPath) {
  if (!HE.IS_WIN) return winPath;
  return winPath.replace(/^([A-Za-z]):/, (_, d) => '/mnt/' + d.toLowerCase()).replace(/\\/g, '/');
}

function main() {
  const shim = makeProtoShim();
  const guard = path.join(HERE, 'abi_layout_check.c');

  // PE 側（參考）
  const pe = nativeRun(
    'cd ' + HE.toShellPath(require('os').tmpdir()) + ' && i686-w64-mingw32-gcc -m32 -S -O0 -w -I' + wslPath(shim) +
    ' -I' + NBUILD_INC + ' -I' + NSRC + '/include -D__i386__ -o abi_pe.s ' +
    wslPath(guard) + ' && cat abi_pe.s');
  if (pe.status !== 0) { console.error('PE 側編譯失敗：\n' + (pe.stderr || pe.stdout).slice(0, 2000)); process.exit(2); }
  const ref = parsePE(pe.stdout);

  // 受測側（wasm32）
  const up = spawnSync(process.execPath, [path.join(HERE, 'unix_probe.js')], {
    encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, ABI: '1', ABI_SHIM: shim } });
  if (up.status !== 0) { console.error('Unix 側編譯失敗：\n' + (up.stderr || '').slice(0, 2000)); process.exit(2); }
  const got = parseWasm(fs.readFileSync(path.join(TMP, 'abi_wasm.ll'), 'utf8'));

  // 3) 逐項比對（以 PE 側的名稱集合為準）
  const bad = [];
  let ok = 0;
  for (const [name, v] of ref) {
    if (!got.has(name)) { bad.push(`${name}: 受測側缺少`); continue; }
    if (got.get(name) !== v) bad.push(`${name}: PE=${v} wasm32=${got.get(name)}`);
    else ok++;
  }
  for (const name of got.keys()) if (!ref.has(name)) bad.push(`${name}: 僅受測側有`);
  // 4) 對齊類別的自我測試（probe：int 之後接 long long）
  //    - PE（mingw）採 MSVC 相容的 8 位元組對齊，必須與 wasm32 相同（PE 與 Unix 的協定結構因此一致）。
  //    - Linux i386（gcc -m32，glibc 結構的來源）採 4 位元組對齊，必須與 wasm32 不同：
  //      這就是 struct stat64 等 glibc 結構不可假設與 i386 相同的原因（見 PLAN §17.1）。
  const P = 'abi_of_abi_probe_b';
  if (!ref.has(P) || !got.has(P)) bad.push(`${P}: 缺少 probe 常數`);
  else if (ref.get(P) !== got.get(P)) bad.push(`probe ${P}: PE=${ref.get(P)} 與 wasm32=${got.get(P)} 不同（PE 與 Unix 協定結構的對齊不一致）`);
  const lin = nativeRun(
    'cd ' + HE.toShellPath(require('os').tmpdir()) + ' && gcc -m32 -S -O0 -w -I' + wslPath(shim) + ' -I' + NSRC + '/include -D__i386__ -o abi_lin.s ' +
    wslPath(guard) + ' && cat abi_lin.s');
  if (lin.status !== 0) bad.push('Linux i386 側編譯失敗，無法做對齊自我測試：' + (lin.stderr || '').slice(0, 300));
  else {
    const linRef = parsePE(lin.stdout);
    const lv = linRef.get(P);
    if (lv === undefined) bad.push('Linux i386 側找不到 probe 常數');
    else if (lv === got.get(P)) bad.push(`守衛失效：Linux i386 與 wasm32 的 probe 同為 ${lv}，無法偵測 long long 4 對 8 的對齊差異`);
    else console.log(`自我測試通過：probe ${P} PE=${ref.get(P)} linux-i386=${lv} wasm32=${got.get(P)}（4 對 8 的差異被偵測）`);
  }

  console.log(`比對項目：${ref.size}，一致 ${ok}，不一致 ${bad.length}`);
  for (const b of bad) console.log('  不一致 ' + b);
  process.exit(bad.length ? 1 : 0);
}

module.exports = { parsePE, parseWasm };
if (require.main === module) main();
