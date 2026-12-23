'use strict';
/*
 * 轉接層 DLL 的遠端更新：執行時從 vendor-assets 分支拿比內嵌更新的版本。
 *
 * 來源：<base>manifest.json（schema 1；每檔 path／size／md5／sha256，可有 rev、abi）＋內容定址的 DLL。
 * 只在「遠端 rev 大於內嵌 rev」或「內嵌沒有這個檔」時下載，所以新版程式不會被舊的遠端檔降級；
 * abi 大於本宿主支援值的不採用（轉接層與宿主端的指令格式要對得上）。
 * 任何一步失敗（離線、HTTP 錯、大小或 SHA-256 不符、逾時）都退回內嵌版本，不丟例外。
 * 下載過的檔案放 Cache Storage；清單抓不到時用上次快取的清單。
 */
const DEFAULT_BASE = 'https://raw.githubusercontent.com/sunneo/tw_stock_db/vendor-assets/vendor/wine-shims/';
const CACHE_NAME = 'fa-wine-shims-v1';
const HOST_ABI = { 'glide3x.dll': 1 };        // 沒列的一律 1
const SAFE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.dll$/;

const hex = (buf) => Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
function subtle() {
  if (typeof crypto !== 'undefined' && crypto.subtle) return crypto.subtle;
  return require('crypto').webcrypto.subtle;
}

async function fetchTimed(fetchImpl, url, opts, ms) {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer;
  const gaveUp = new Promise((_, no) => { timer = setTimeout(() => { if (ac) ac.abort(); no(new Error('逾時 ' + url)); }, ms); });
  try {
    const work = (async () => {
      const r = await fetchImpl(url, Object.assign({}, opts, ac ? { signal: ac.signal } : {}));
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return new Uint8Array(await r.arrayBuffer());
    })();
    return await Promise.race([work, gaveUp]);
  } finally { clearTimeout(timer); }
}

/**
 * opts：shims（內嵌表 name → {md5, rev?}）、base、fetchImpl、cacheStorage、manifestMs、fileMs。
 * 回傳 { files: {name: Uint8Array}, notes: [字串] }。
 */
async function loadRemoteShims(opts) {
  const { shims } = opts;
  const base = opts.base || DEFAULT_BASE;
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const storage = opts.cacheStorage || (typeof caches !== 'undefined' ? caches : null);
  const out = { files: {}, notes: [] };
  if (!fetchImpl) return out;
  let cache = null;
  try { cache = storage ? await storage.open(CACHE_NAME) : null; } catch (_) { cache = null; }
  const cached = async (url) => { try { const hit = cache && await cache.match(url); return hit ? new Uint8Array(await hit.arrayBuffer()) : null; } catch (_) { return null; } };
  const keep = async (url, bytes) => { try { if (cache) await cache.put(url, new Response(bytes.slice())); } catch (_) { /* 配額不足就不快取 */ } };

  const mUrl = base + 'manifest.json';
  let manifest, raw;
  try {
    raw = await fetchTimed(fetchImpl, mUrl + '?_cb=' + Date.now(), { cache: 'no-store' }, opts.manifestMs || 3000);
    manifest = JSON.parse(new TextDecoder().decode(raw));
    if (manifest.schema !== 1 || !manifest.files) throw new Error('不認得的清單');
    await keep(mUrl, raw);
  } catch (e) {
    raw = await cached(mUrl);
    try { manifest = raw && JSON.parse(new TextDecoder().decode(raw)); } catch (_) { manifest = null; }
    if (!manifest || manifest.schema !== 1 || !manifest.files) { out.notes.push('清單抓不到，用內嵌版本：' + e.message); return out; }
    out.notes.push('清單抓不到，用上次快取的清單：' + e.message);
  }

  await Promise.all(Object.entries(manifest.files).map(async ([name, f]) => {
    if (!SAFE.test(name) || !f || !SAFE.test(String(f.path))) return;
    const own = Object.prototype.hasOwnProperty.call(shims, name) ? shims[name] : null;
    if (own && (own.md5 === f.md5 || (f.rev || 1) <= (own.rev || 1))) return;
    if ((f.abi || 1) > (HOST_ABI[name] || 1)) { out.notes.push(name + ' 需要較新的程式（abi ' + f.abi + '），用內嵌版本'); return; }
    const url = base + f.path;
    const good = async (b) => b && b.length === f.size && hex(await subtle().digest('SHA-256', b)) === f.sha256;
    try {
      let b = await cached(url);
      if (!await good(b)) {
        b = await fetchTimed(fetchImpl, url, { cache: 'no-store' }, opts.fileMs || 15000);
        if (!await good(b)) throw new Error('大小或 SHA-256 不符');
        await keep(url, b);
      }
      out.files[name] = b;
    } catch (e) { out.notes.push(name + ' 下載失敗，用內嵌版本：' + e.message); }
  }));
  return out;
}

module.exports = { loadRemoteShims, DEFAULT_BASE, HOST_ABI, CACHE_NAME };
