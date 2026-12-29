'use strict';
/* InstallShield 3 世代安裝引擎（通用形狀，不寫死單一遊戲）。
 * 這一代安裝程式本體是 16-bit NE，產品沒有 16-bit 執行層；安裝這件事本身由
 * 腳本（SETUP.INS）＋DATA.TAG＋DATA1.CAB 標頭描述：檔案清單、捷徑、登錄鍵。
 * DATA1.CAB 在這一代常見是標頭（元件/檔案群組/檔案表/捷徑表），檔案本體是
 * 光碟上的散檔；本引擎解析標頭與 DATA.TAG，產生安裝計畫，再由呼叫端提供的
 * io 把檔案裝進宿主 prefix 資料夾的 drive_c/Program Files/...，登錄寫入
 * registry journal（reg_journal.js 格式）持久化。
 */
const INSTALLER_FILES = new Set([
  'setup.exe', '_setup.dll', '_isdel.exe', '_inst32i.ex_', 'setup.ins', 'setup.ini',
  'setup.lid', 'setup.bmp', 'data.tag', 'layout.bin', 'data1.cab', '_sys1.cab',
  '_user1.cab', 'lang.dat', 'os.dat',
]);
function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (const enc of ['big5', 'gbk', 'shift_jis']) {
    try { return new TextDecoder(enc).decode(b); } catch (_) { /* next */ }
  }
  return Buffer.from(b).toString('latin1');
}
function parseIni(bytes) {
  const out = {}; let sec = '';
  for (const line of decodeText(bytes).split(/\r?\n/)) {
    const m = /^\s*\[(.+)\]\s*$/.exec(line); if (m) { sec = m[1].trim(); out[sec] = out[sec] || {}; continue; }
    const kv = /^\s*([^=;]+)=(.*)$/.exec(line);
    if (kv) { (out[sec] = out[sec] || {})[kv[1].trim()] = kv[2].trim(); }
  }
  return out;
}
function parseDataTag(bytes) {
  const ini = parseIni(bytes), t = ini.TagInfo || {};
  return { company: t.Company || '', application: t.Application || '', version: t.Version || '', category: t.Category || '' };
}
/* DATA1.CAB 標頭字串表：檔案名、捷徑目標（<TARGETDIR>\x.exe）、目錄名。 */
function parseCabHeader(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 512 || String.fromCharCode(...b.subarray(0, 3)) !== 'ISc') throw new Error('不是 InstallShield CAB 標頭（缺 ISc 簽名）');
  const strings = [];
  let cur = [];
  const flush = () => { if (cur.length >= 2) strings.push(decodeText(Uint8Array.from(cur))); cur = []; };
  for (const c of b) { if (c >= 0x20) cur.push(c); else flush(); }
  flush();
  const fileNames = [], shortcuts = [], dirs = [];
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i];
    const sc = /^<TARGETDIR>\\(.+\.exe)$/i.exec(s);
    if (sc) { shortcuts.push({ name: strings[i - 1] || sc[1], target: sc[1] }); continue; }
    if (/^[A-Za-z0-9_][^\\]*\.[A-Za-z0-9]{2,4}$/.test(s)) fileNames.push(s);
    else if (/^[A-Za-z0-9_]+\\[A-Za-z0-9_]+$/.test(s)) dirs.push(s);
  }
  return { strings, fileNames, shortcuts, dirs };
}
function planInstall({ dataTag, cab, looseFiles, targetDir }) {
  if (!dataTag || !dataTag.application) throw new Error('DATA.TAG 缺 Application，無法決定安裝目錄');
  const dir = targetDir || ('C:\\Program Files\\' + [dataTag.company, dataTag.application].filter(Boolean).join('\\'));
  const files = [], skipped = [];
  for (const rel of looseFiles) {
    const norm = String(rel).replace(/\\/g, '/').replace(/^\.\//, '');
    const base = norm.split('/').pop().toLowerCase();
    if (!norm.includes('/') && INSTALLER_FILES.has(base)) { skipped.push(norm); continue; }
    files.push({ src: norm, dest: dir + '\\' + norm.replace(/\//g, '\\') });
  }
  const cabNames = new Set((cab ? cab.fileNames : []).map((n) => n.toLowerCase()));
  const looseNames = new Set(files.map((f) => f.src.split('/').pop().toLowerCase()));
  const missing = [...cabNames].filter((n) => !looseNames.has(n));
  const key = 'Software\\' + [dataTag.company, dataTag.application, dataTag.version].filter(Boolean).join('\\');
  return {
    targetDir: dir, files, skipped, missing,
    shortcuts: (cab ? cab.shortcuts : []).map((s) => ({ name: s.name, target: dir + '\\' + s.target })),
    registry: [
      { hive: 'HKLM', key, values: { InstallDir: dir, Version: dataTag.version || '', Application: dataTag.application } },
      { hive: 'HKLM', key: 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + dataTag.application,
        values: { DisplayName: dataTag.application, DisplayVersion: dataTag.version || '', InstallLocation: dir, Publisher: dataTag.company || '' } },
    ],
  };
}
/* registry journal（reg_journal.js 保存格式）合併：安裝寫入的鍵值進同一份 registry.json。
 * 空機碼 journal 不會保存（apply 只輸出有值的機碼），所以每個鍵都帶值。 */
function registryJournalEntries(plan) {
  const enc = (s) => Buffer.from(String(s), 'utf16le').toString('base64');
  return plan.registry.map((r) => ({
    p: '\\Registry\\Machine\\' + r.key,
    vals: Object.fromEntries(Object.entries(r.values).map(([n, v]) => [n, [1, enc(v + '\0')]])),
  }));
}
function mergeRegistryJournal(saved, plan) {
  const out = { v: 1, keys: saved && saved.v === 1 ? saved.keys.slice() : [] };
  for (const e of registryJournalEntries(plan)) {
    const i = out.keys.findIndex((k) => k.p.toLowerCase() === e.p.toLowerCase());
    if (i >= 0) out.keys[i] = { p: e.p, vals: Object.assign({}, out.keys[i].vals, e.vals) };
    else out.keys.push(e);
  }
  return out;
}
/* io: { mkdir(rel), copyFile(srcRel, destRel)->bytes, readRegistry()->object|null, writeRegistry(obj) }
 * destRel 以 drive_c 為根（'Program Files/...'），宿主上就是 prefix 資料夾裡看得到的檔案。 */
async function executeInstall(plan, io, onProgress) {
  let bytes = 0, done = 0;
  for (const f of plan.files) {
    const destRel = f.dest.replace(/^C:\\/i, '').replace(/\\/g, '/');
    const slash = destRel.lastIndexOf('/');
    if (slash > 0) await io.mkdir(destRel.slice(0, slash));
    bytes += await io.copyFile(f.src, destRel);
    done++;
    if (onProgress) onProgress({ done, total: plan.files.length, bytes, file: f.src });
  }
  const saved = io.readRegistry ? await io.readRegistry() : null;
  const journal = mergeRegistryJournal(saved, plan);
  if (io.writeRegistry) await io.writeRegistry(journal);
  return { files: done, bytes, targetDir: plan.targetDir, registryKeys: plan.registry.map((r) => r.hive + '\\' + r.key), shortcuts: plan.shortcuts, missing: plan.missing };
}
module.exports = { INSTALLER_FILES, decodeText, parseIni, parseDataTag, parseCabHeader, planInstall, registryJournalEntries, mergeRegistryJournal, executeInstall };
