'use strict';
// §2.346 overlay 跨 session 持久化 bundle（純函數）；§2.347 COW 目錄匯入/收集 helper（fs 注入）＋worker_entry 接線（預設關）。
// 語意：files＝COW 變更檔（相對 /.wine-exe 的 rel 路徑＋內容）；whiteouts＝已刪除的原有檔。
// rename 表示為 whiteout(舊)＋file(新)；同路徑同時出現在兩者時 file 勝（刪後重建）。
// bundle 為 JSON-safe 物件，宿主可存 IndexedDB/FAP；decode 嚴格驗證路徑與大小上限。
const BUNDLE_VERSION = 1;
const LIMITS = { maxFiles: 4096, maxFileBytes: 32 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024, maxWhiteouts: 4096 };

function normalizePath(p) {
  if (typeof p !== 'string' || !p) throw new Error('overlay bundle: 路徑須為非空字串');
  const s = p.replace(/\\/g, '/');
  if (/^[a-zA-Z]:/.test(s) || s.startsWith('/')) throw new Error('overlay bundle: 不允許絕對路徑 ' + p);
  const parts = s.split('/').filter((x) => x && x !== '.');
  if (!parts.length || parts.includes('..')) throw new Error('overlay bundle: 不允許路徑 ' + p);
  return parts.join('/');
}

function toB64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function fromB64(b64) {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4) throw new Error('overlay bundle: base64 不合法');
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function checkLimits(nFiles, nWhiteouts, total, limits) {
  const L = Object.assign({}, LIMITS, limits || {});
  if (nFiles > L.maxFiles) throw new Error('overlay bundle: 檔案數超過上限 ' + L.maxFiles);
  if (nWhiteouts > L.maxWhiteouts) throw new Error('overlay bundle: whiteout 數超過上限 ' + L.maxWhiteouts);
  if (total > L.maxTotalBytes) throw new Error('overlay bundle: 總大小超過上限 ' + L.maxTotalBytes);
  return L;
}

// files: [{path, bytes:Uint8Array|Buffer}]；whiteouts: [path]
function encodeOverlayBundle(files, whiteouts, limits) {
  const byPath = new Map();
  for (const f of files || []) {
    const path = normalizePath(f && f.path);
    const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes || []);
    byPath.set(path, bytes); // 同路徑後者勝
  }
  const L = checkLimits(byPath.size, 0, 0, limits);
  let total = 0; const outFiles = [];
  for (const path of [...byPath.keys()].sort()) {
    const bytes = byPath.get(path);
    if (bytes.length > L.maxFileBytes) throw new Error('overlay bundle: 單檔超過上限 ' + path);
    total += bytes.length;
    outFiles.push({ path, size: bytes.length, b64: toB64(bytes) });
  }
  const wo = [...new Set((whiteouts || []).map(normalizePath))].filter((p) => !byPath.has(p)).sort();
  checkLimits(outFiles.length, wo.length, total, limits);
  return { v: BUNDLE_VERSION, totalBytes: total, files: outFiles, whiteouts: wo };
}

function decodeOverlayBundle(bundle, limits) {
  if (!bundle || bundle.v !== BUNDLE_VERSION || !Array.isArray(bundle.files) || !Array.isArray(bundle.whiteouts))
    throw new Error('overlay bundle: 格式/版本不合法');
  const byPath = new Map(); let total = 0;
  const L = checkLimits(bundle.files.length, bundle.whiteouts.length, 0, limits);
  for (const f of bundle.files) {
    const path = normalizePath(f && f.path);
    const bytes = fromB64(f && f.b64);
    if (f.size !== bytes.length) throw new Error('overlay bundle: size 不符 ' + path);
    if (bytes.length > L.maxFileBytes) throw new Error('overlay bundle: 單檔超過上限 ' + path);
    if (!byPath.has(path)) total += bytes.length; else total += bytes.length - byPath.get(path).length;
    byPath.set(path, bytes);
  }
  checkLimits(byPath.size, bundle.whiteouts.length, total, limits);
  if (bundle.totalBytes !== undefined && bundle.totalBytes !== total)
    throw new Error('overlay bundle: totalBytes 不符');
  const wo = [...new Set(bundle.whiteouts.map(normalizePath))].filter((p) => !byPath.has(p)).sort();
  return { files: [...byPath.keys()].sort().map((path) => ({ path, bytes: byPath.get(path) })), whiteouts: wo, totalBytes: total };
}

// §2.347 啟動還原：bundle 變更檔寫進 COW 目錄（cowDir＝HOST_ROOT + '/.wine-exe'，wsrv_host COW 落點），
// whiteouts 併入 overlay 的 whiteouts Set（file 勝：同路徑先刪 whiteout）。回傳統計；bundle 不合法 throw。
function importOverlayToCow(fs, cowDir, bundle, whiteoutsSet) {
  const d = decodeOverlayBundle(bundle);
  for (const f of d.files) {
    const p = cowDir + '/' + f.path;
    fs.mkdirSync(p.slice(0, p.lastIndexOf('/')), { recursive: true });
    fs.writeFileSync(p, f.bytes);
    if (whiteoutsSet) whiteoutsSet.delete(f.path);
  }
  if (whiteoutsSet) for (const w of d.whiteouts) whiteoutsSet.add(w);
  return { files: d.files.length, whiteouts: d.whiteouts.length, totalBytes: d.totalBytes };
}

// §2.347 結束收集：遞迴掃 COW 目錄，與 originalTree（exe＋appFiles 原始樹）逐 byte 相同者
// 是 COW 複製未改（開檔寫入模式觸發），不入 bundle；其餘變更/新增檔＋whiteouts 編碼回傳。
function collectOverlayFromCow(fs, cowDir, originalTree, whiteouts, limits) {
  const files = [];
  const walk = (rel) => {
    let names; try { names = fs.readdirSync(rel ? cowDir + '/' + rel : cowDir); } catch (_) { return; }
    for (const name of names) {
      const r = rel ? rel + '/' + name : name;
      let st; try { st = fs.statSync(cowDir + '/' + r); } catch (_) { continue; }
      if (st.isDirectory()) { walk(r); continue; }
      const bytes = new Uint8Array(fs.readFileSync(cowDir + '/' + r));
      const orig = originalTree && originalTree[r];
      if (orig && orig.length === bytes.length && orig.every((v, i) => v === bytes[i])) continue;
      files.push({ path: r, bytes });
    }
  };
  walk('');
  return encodeOverlayBundle(files, whiteouts ? [...whiteouts] : [], limits);
}

module.exports = { BUNDLE_VERSION, LIMITS, normalizePath, encodeOverlayBundle, decodeOverlayBundle, importOverlayToCow, collectOverlayFromCow };
