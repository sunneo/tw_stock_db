// 產出 console 版 Wine 執行資產（供網頁／桌面下載；上傳到 wspi-wasm-assets 是另一步，這裡只寫本機目錄）：
//   node tools/build_wine_assets.js [輸出目錄，預設 $TMPDIR/wine-assets]
// 內容（皆為已實測 hello.exe／m0.exe 會讀到的檔案）：
//   wine/unix_min.wasm、wine/wsrv.wasm       Wine 10.0 Unix 側與 wineserver 編成 wasm32（unix_link.js／wsrv 建置的產物）
//   wine/i386-windows/*.dll                  Wine 內建 PE dll（來自本機 wine-install；host_env.js 的 INSTALL）
//   wine/nls/*.nls                           NLS 資料
//   wine/prefix/*.reg                        已啟動前綴的登錄檔（原生 wineboot 後；含 boot_volatile_*.reg）
//   wine/manifest.json                       每個檔案的大小與 SHA-256
//   wine/LICENSES.md                         授權清單（Wine 為 LGPL-2.1+；每個檔案的來源與對應原始碼）
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const HE = require('../host_env.js');

const OUT = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'wine-assets'));
const W = path.join(OUT, 'wine');
const TMP = os.tmpdir();
const DLLS = ['ntdll.dll', 'kernel32.dll', 'kernelbase.dll', 'msvcrt.dll', 'tzres.dll', 'apisetschema.dll',
  // GUI 程式（user32 系列）：win32u 的 Unix 側已編進 unix_min.wasm；以下是 PE 側與它們的相依
  'win32u.dll', 'user32.dll', 'gdi32.dll', 'imm32.dll', 'advapi32.dll', 'sechost.dll', 'rpcrt4.dll', 'ucrtbase.dll', 'ole32.dll', 'combase.dll', 'coml2.dll', 'uxtheme.dll',
  // winemine／ReactOS 小程式需要：comctl32／shell32 及其 import 鏈（shcore、shlwapi；以 objdump 遞迴檢查，其餘已在上面）
  // 記事本（Wine 內建 notepad.exe）需要：comdlg32 及其 import 鏈（winspool.drv；以 objdump 遞迴檢查）
  'comdlg32.dll', 'winspool.drv', 'compstui.dll',
  'comctl32.dll', 'shell32.dll', 'shcore.dll', 'shlwapi.dll',
  // Diablo SNet provider（battle/standard.snp）import 鏈：wsock32→iphlpapi→dnsapi/nsi/ws2_32（ws2_32 已在資產）、tapi32；
  // hid/setupapi/cabinet 為已知資產缺口（HANDOFF 2.165：只複製進目錄不進 manifest 等於沒載入）
  'wsock32.dll', 'iphlpapi.dll', 'dnsapi.dll', 'nsi.dll', 'tapi32.dll', 'hid.dll', 'setupapi.dll', 'cabinet.dll'];
const NLS = ['locale.nls', 'l_intl.nls', 'sortdefault.nls', 'normnfc.nls', 'c_1252.nls', 'c_437.nls', 'c_20127.nls', 'c_932.nls', 'c_936.nls', 'c_949.nls', 'c_950.nls'];
const REGS = ['system.reg', 'user.reg', 'userdef.reg', 'boot_volatile_machine.reg', 'boot_volatile_user.reg'];

const files = [];
function put(rel, bytes) {
  const dest = path.join(W, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
  files.push({ path: rel, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
}
const need = (p) => { if (!fs.existsSync(p)) throw new Error('缺少 ' + p); return fs.readFileSync(p); };

fs.rmSync(W, { recursive: true, force: true });
put('unix_min.wasm', need(path.join(TMP, 'unix_min.wasm')));
put('wsrv.wasm', need(path.join(TMP, 'wsrv.wasm')));
const dllDir = HE.nativeToHost(HE.INSTALL + '/lib/wine/i386-windows');
for (const f of DLLS) put('i386-windows/' + f, need(path.join(dllDir, f)));
const nlsDir = HE.nativeToHost(HE.INSTALL + '/share/wine/nls');
for (const f of NLS) put('nls/' + f, need(path.join(nlsDir, f)));
// 字型（自己散布；授權見 LICENSES.md）：來源目錄預設 ai-temp/wine-fonts-src（不進 git），缺檔即失敗。
//   Liberation Sans／Serif／Mono（SIL OFL 1.1）：Arial／Times New Roman／Courier New 的替代（與 Wine 的 FontSubstitutes 對應）
//   DejaVu Sans（Bitstream Vera 衍生，可自由散布）：Liberation 沒有的字形的後備
//   NotoSansCJKtc-Regular.otf（SIL OFL 1.1）：Noto Sans CJK TC 的子集（Latin＋常用標點＋Big5 第一級字），繁中顯示用
const FONT_SRC = process.env.WINE_FONTS_SRC || path.resolve(__dirname, '../../../../../../ai-temp/wine-fonts-src');
const FONTS = ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-BoldItalic.ttf',
  'LiberationSerif-Regular.ttf', 'LiberationSerif-Bold.ttf', 'LiberationSerif-Italic.ttf', 'LiberationSerif-BoldItalic.ttf',
  'LiberationMono-Regular.ttf', 'LiberationMono-Bold.ttf', 'LiberationMono-Italic.ttf', 'LiberationMono-BoldItalic.ttf',
  'DejaVuSans.ttf', 'DejaVuSans-Bold.ttf', 'NotoSansCJKtc-Regular.otf'];
const FONT_LICENSES = ['LICENSE-liberation.txt', 'LICENSE-dejavu.txt', 'LICENSE-noto-cjk.txt'];
for (const f of FONTS) put('fonts/' + f, need(path.join(FONT_SRC, f)));
for (const f of FONT_LICENSES) put('fonts/licenses/' + f, need(path.join(FONT_SRC, f)));
// 前綴登錄檔含建置機的使用者名稱、電腦名稱（wineboot 寫入）：公開資產不得帶個人／公司資訊，一律換成通用名稱。
// 換完後再掃一次，仍殘留就失敗（不默默放行）。
// 網路／主機識別值（登錄檔）：Domain、DhcpDomain、NV Domain、SearchList 清空；主機名稱換成通用名稱；MachineGuid 換固定值。
// 只比對整個值名稱，其他值不動。
const CLEAR_VALUES = ['Domain', 'DhcpDomain', 'NV Domain', 'SearchList'];
const GENERIC_VALUES = { ComputerName: 'WASM-WINE', Hostname: 'WASM-WINE', 'NV Hostname': 'WASM-WINE', DhcpHostname: 'WASM-WINE', MachineGuid: '00000000-0000-4000-8000-000000000001' };
function deidentifyReg(text) {
  return text.split('\n').map((line) => {
    const m = /^"([^"]+)"="([^"]*)"(\r?)$/.exec(line);
    if (!m) return line;
    if (CLEAR_VALUES.includes(m[1])) return '"' + m[1] + '"=""' + m[3];
    if (Object.prototype.hasOwnProperty.call(GENERIC_VALUES, m[1])) return '"' + m[1] + '"="' + GENERIC_VALUES[m[1]] + '"' + m[3];
    return line;
  }).join('\n');
}
const secrets = [os.userInfo().username, os.hostname(), process.env.USERDNSDOMAIN, process.env.COMPUTERNAME].filter(Boolean);
const cn = /"ComputerName"="([^"]+)"/.exec(need(path.join(TMP, 'wineprefix', 'system.reg')).toString('utf8'));
if (cn && cn[1] !== 'WASM-WINE') secrets.push(cn[1]);   // 已去識別化的前綴（電腦名稱就是 WASM-WINE）：不當成洩漏
for (const f of REGS) {
  let t = need(path.join(TMP, 'wineprefix', f)).toString('utf8');
  for (const x of new Set(secrets)) t = t.split(x).join(x === (cn && cn[1]) ? 'WASM-WINE' : 'wine');
  t = deidentifyReg(t);
  put('prefix/' + f, Buffer.from(t, 'utf8'));
}

// 建置後掃描：本機的網域、電腦名、使用者名（完整值與各段）不得出現在任何資產檔（UTF-8／ASCII、UTF-16LE、UTF-16BE，不分大小寫）。
// 命中即移除輸出目錄並失敗；錯誤訊息只列檔案與片段編號，不列片段內容。
function identityFragments() {
  const out = new Set();
  for (const v of [process.env.USERDNSDOMAIN, process.env.COMPUTERNAME, process.env.USERNAME, os.hostname(), os.userInfo().username]) {
    const full = (v || '').trim().toLowerCase();
    if (full.length >= 3) out.add(full);
    for (const p of full.split(/[.\-_\s]+/)) if (p.length >= 5) out.add(p);
  }
  return [...out];
}
function scanAssetsForIdentity(dir, frags) {
  const hits = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      const buf = fs.readFileSync(p);
      const even = buf.subarray(0, buf.length - (buf.length % 2));
      const views = {
        'ascii': buf.toString('latin1'),
        'utf-16le': buf.toString('utf16le'),
        'utf-16le(奇數位移)': buf.subarray(1).toString('utf16le'),
        'utf-16be': Buffer.from(even).swap16().toString('utf16le'),
      };
      for (const [enc, s] of Object.entries(views)) {
        const low = s.toLowerCase();
        frags.forEach((f, i) => { if (low.includes(f)) hits.push(path.relative(dir, p) + ' 含第 ' + (i + 1) + ' 個本機識別片段（' + enc + '）'); });
      }
    }
  };
  walk(dir);
  return hits;
}
function scanOrFail() {
  const hits = scanAssetsForIdentity(W, identityFragments());
  if (hits.length) {
    fs.rmSync(W, { recursive: true, force: true });
    throw new Error('資產含本機識別資訊，建置中止（' + hits.length + ' 處）：\n  ' + hits.join('\n  '));
  }
}

const manifest = { schema: 1, name: 'wine-console', wine: '10.0', files };
fs.writeFileSync(path.join(W, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
fs.writeFileSync(path.join(W, 'LICENSES.md'), `# Wine console 資產授權清單

本目錄的檔案由 Wine 10.0（https://www.winehq.org/ ，原始碼 https://dl.winehq.org/wine/source/10.0/wine-10.0.tar.xz）建置，
Wine 以 GNU LGPL 2.1 或更新版授權。對應原始碼為上述 tarball 加上本專案的建置補丁
（desktop-app/renderer/src/winewasm/wine-native/unix_probe.js 的 PATCHES；unix 與 wineserver 的修改部分皆在其中，可重現）。

| 檔案 | 說明 | 授權 |
|---|---|---|
| unix_min.wasm | Wine ntdll 與 win32u 的 Unix 側（dlls/ntdll/unix、dlls/win32u）加上本專案的 wasmdrv 使用者驅動，編成 wasm32 | LGPL-2.1+ |
| wsrv.wasm | wineserver（server/）編成 wasm32 | LGPL-2.1+ |
| i386-windows/*.dll | Wine 內建 PE：${DLLS.join('、')} | LGPL-2.1+ |
| nls/*.nls | Wine 的 NLS 資料（nls/ 由 Unicode Consortium 資料產生） | LGPL-2.1+（資料來源：Unicode License） |
| prefix/*.reg | 以原生 wineboot 初始化的前綴登錄檔（內容由 Wine 的 wine.inf 產生） | LGPL-2.1+ |
| fonts/LiberationSans／Serif／Mono-*.ttf | Liberation Fonts 2.1.5（Red Hat／Google；Debian fonts-liberation2）；Arial／Times New Roman／Courier New 的替代 | SIL OFL 1.1（全文：fonts/licenses/LICENSE-liberation.txt） |
| fonts/DejaVuSans*.ttf | DejaVu Sans（Bitstream Vera 衍生）；後備字形 | DejaVu 授權（Bitstream Vera 條款＋公有領域增補，全文：fonts/licenses/LICENSE-dejavu.txt） |
| fonts/NotoSansCJKtc-Regular.otf | Noto Sans CJK TC（Google／Adobe）的子集：Latin、常用標點與全形、Big5 第一級字（6008 字元）；由 fonttools pyftsubset 產生 | SIL OFL 1.1（全文：fonts/licenses/LICENSE-noto-cjk.txt） |

字型來源：Debian 套件 fonts-liberation、fonts-dejavu-core、fonts-noto-cjk（本機安裝檔，未修改，僅 Noto 做子集化）。
完整性：manifest.json 記錄每個檔案的大小與 SHA-256，載入端必須驗證。
未列入：任何 Microsoft 程式碼或 Microsoft 字型（Tahoma、MS Sans Serif、Courier New 等皆以上列替代字型取代）。
`);
scanOrFail();
console.log('已寫出 ' + W + '（' + files.length + ' 個檔案，' + files.reduce((n, f) => n + f.size, 0) + ' 位元組）');
