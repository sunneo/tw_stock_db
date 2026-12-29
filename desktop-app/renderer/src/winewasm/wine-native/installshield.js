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

/* ISO9660/Joliet 安裝來源：以 range read 逐段讀，不把整個映像載入記憶體。
 * read(offset,length)->Promise<Uint8Array>；回傳與資料夾來源同形狀的
 * [{rel,size,read(),readRange(offset,length)}]，readRange 供大檔分段複製。
 * 優先 Joliet supplementary descriptor（長檔名/大小寫），沒有才用 primary。 */
async function listIso9660Files({ size, read }) {
  const SECTOR = 2048;
  if (!Number.isFinite(size) || size < 17 * SECTOR || typeof read !== 'function') throw new Error('不是 ISO9660 映像（太小或缺 range read）');
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  let pvd = null, joliet = null;
  for (let sec = 16; sec < 256 && (sec + 1) * SECTOR <= size; sec++) {
    const d = await read(sec * SECTOR, SECTOR);
    if (d.length < SECTOR || d[1] !== 0x43 || d[2] !== 0x44 || d[3] !== 0x30 || d[4] !== 0x30 || d[5] !== 0x31) break; // CD001
    if (d[0] === 255) break;
    if (d[0] === 1 && !pvd) pvd = d;
    if (d[0] === 2 && d[88] === 0x25 && d[89] === 0x2f && (d[90] === 0x40 || d[90] === 0x43 || d[90] === 0x45)) joliet = d;
    if (pvd && joliet) break;
  }
  const desc = joliet || pvd;
  if (!desc) throw new Error('不是 ISO9660 映像（缺 primary volume descriptor）');
  const isJoliet = !!joliet;
  const parseRecord = (b, o) => {
    const len = b[o]; if (!len) return null;
    if (len < 34 || o + len > b.length) throw new Error('ISO9660 目錄紀錄損壞');
    const nameLen = b[o + 32];
    if (33 + nameLen > len) throw new Error('ISO9660 檔名超出目錄紀錄');
    const raw = b.subarray(o + 33, o + 33 + nameLen);
    const flags = b[o + 25], isDir = (flags & 2) !== 0;
    let name;
    if (raw.length === 1 && (raw[0] === 0 || raw[0] === 1)) name = raw[0] === 0 ? '.' : '..';
    else if (isJoliet) name = new TextDecoder('utf-16be').decode(raw);
    else { name = new TextDecoder('ascii').decode(raw); if (!isDir) name = name.replace(/;\d+$/, ''); if (name.endsWith('.')) name = name.slice(0, -1); }
    return { name, extent: u32(b, o + 2), size: u32(b, o + 10), flags, isDir };
  };
  const root = parseRecord(desc, 156);
  if (!root || !root.isDir) throw new Error('ISO9660 根目錄紀錄缺失');
  const out = [];
  const walk = async (rec, rel) => {
    if (rec.size > 64 * 1024 * 1024) throw new Error('ISO9660 目錄過大：' + (rel || '/'));
    const data = await read(rec.extent * SECTOR, rec.size);
    for (let sec = 0; sec < data.length; sec += SECTOR) {
      let o = sec; const end = Math.min(sec + SECTOR, data.length);
      while (o < end && data[o]) {
        const e = parseRecord(data, o); o += data[o];
        if (!e || e.name === '.' || e.name === '..') continue;
        if (e.name.includes('/') || e.name.includes('\\')) throw new Error('ISO9660 檔名含路徑分隔符：' + e.name);
        const child = rel ? rel + '/' + e.name : e.name;
        if (e.isDir) { await walk(e, child); continue; }
        if (e.flags & 0x80) throw new Error('ISO9660 multi-extent 檔案尚未支援：' + child);
        const base = e.extent * SECTOR, fsize = e.size;
        out.push({ rel: child, size: fsize,
          readRange: async (off, len) => {
            const n = Math.max(0, Math.min(len, fsize - off));
            return n ? read(base + off, n) : new Uint8Array(0);
          },
          read: async () => read(base, fsize) });
      }
    }
  };
  await walk(root, '');
  return out;
}

/* AUTORUN.INF：掛載光碟後自動跑的入口。open= 指向安裝程式或一般程式；
 * shellexecute= 是另一種寫法。解析大小寫不敏感，值可帶引號與參數。 */
function parseAutorun(bytes) {
  const ini = parseIni(bytes);
  let sec = {};
  for (const k of Object.keys(ini)) if (k.toLowerCase() === 'autorun') sec = ini[k];
  const get = (name) => { for (const k of Object.keys(sec)) if (k.toLowerCase() === name) return sec[k]; return ''; };
  return { open: get('open') || get('shellexecute'), icon: get('icon'), label: get('label') };
}
function splitAutorunCommand(open) {
  const s = String(open || '').trim();
  if (!s) return { target: '', args: '' };
  if (s[0] === '"') { const e = s.indexOf('"', 1); if (e > 0) return { target: s.slice(1, e), args: s.slice(e + 1).trim() }; }
  const m = /^(\S+\.exe)(?:\s+(.*))?$/i.exec(s) || /^(\S+)(?:\s+(.*))?$/.exec(s);
  return { target: m[1], args: (m[2] || '').trim() };
}
/* 決定掛載後做什麼：fileNames 是光碟相對路徑清單；targetKind 是目標 exe 頭判讀
 * （'pe' 32 位元、'ne' 16 位元、'unknown'）。不猜：缺檔/不支援都明講。 */
function decideAutorun({ autorun, fileNames, targetKind }) {
  if (!autorun || !autorun.open) return { action: 'none', reason: '沒有 AUTORUN.INF 或缺 open=' };
  const { target, args } = splitAutorunCommand(autorun.open);
  const rel = target.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
  const names = new Map((fileNames || []).map((n) => [String(n).toLowerCase(), String(n)]));
  const hit = names.get(rel.toLowerCase());
  if (!hit) return { action: 'missing', target: rel, args, reason: 'AUTORUN 指向的 ' + rel + ' 不在光碟上' };
  const dir = hit.includes('/') ? hit.slice(0, hit.lastIndexOf('/') + 1) : '';
  const hasInstall = (names.has('data.tag') && names.has('setup.ins')) ||
    (names.has((dir + 'data.tag').toLowerCase()) && names.has((dir + 'setup.ins').toLowerCase()));
  const base = hit.split('/').pop();
  const setupLike = /^(setup|install|_setup|_inst32i)/i.test(base);
  if (hasInstall && (setupLike || targetKind === 'ne')) return { action: 'install', target: hit, args };
  if (targetKind === 'ne') return { action: 'unsupported', target: hit, args, reason: hit + ' 是 16 位元程式，產品沒有 16 位元執行層' };
  if (/\.exe$/i.test(hit)) return { action: 'run', target: hit, args };
  return { action: 'unsupported', target: hit, args, reason: 'AUTORUN 目標不是 exe：' + hit };
}
module.exports = { parseAutorun, splitAutorunCommand, decideAutorun, listIso9660Files, INSTALLER_FILES, decodeText, parseIni, parseDataTag, parseCabHeader, planInstall, registryJournalEntries, mergeRegistryJournal, executeInstall };
