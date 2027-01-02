// 批次下載（download_urls 工具的主行程端）：給網址清單與資料夾，直接抓下來寫檔。
// 為什麼在主行程：renderer 的 fetch 受 CORS 限制，沙盒裡的 Python／bash 沒有對外網路；沒有這個工具，
// 模型拿到 42 個 mp3 連結後只能用瀏覽器一個一個點（使用者 2026-12-29 回報）。
// 寫入範圍：已授權的資料夾底下直接寫；其他地方先跳確認框問使用者。
"use strict";

const fs = require("fs");
const path = require("path");

const MAX_ITEMS = 500;
const CONCURRENCY = 4;
const ATTEMPTS = 3;
const IDLE_TIMEOUT_MS = 60000; // 這麼久沒收到任何資料就放棄這個檔案（大檔案只要持續有資料就不限總時間）

function safeName(name) {
  let n = String(name || "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/[. ]+$/, "").replace(/^\.+/, "_");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = "_" + n;
  if (n.length > 180) { const ext = path.extname(n).slice(0, 20); n = n.slice(0, 180 - ext.length) + ext; }
  return n;
}

function nameFromUrl(u) {
  const last = u.pathname.split("/").filter(Boolean).pop() || "";
  try { return safeName(decodeURIComponent(last)); } catch (_) { return safeName(last); }
}

// ── 照指定格式命名（name_pattern）──：來自使用者實際用過的三個範本（檔名消毒／照要求命名／下載）
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unescapeHtml = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== "#") return Object.prototype.hasOwnProperty.call(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : m;
  const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

// 消毒成只剩文字／數字／. - _ 的檔名段："Dino's Gift" → "Dinos_Gift"、"Run！Alice?" → "Run_Alice"
function cleanPart(s) {
  return unescapeHtml(s).replace(/['’]/g, "").replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, "_").replace(/^[_.]+|[_.]+$/g, "");
}

// pattern 佔位：{seq}（{seq:03} 補零）{title} {name}（原主檔名）{ext}（含點）。title 沒給就用原主檔名；strip 是原主檔名要去掉部分的正規式
function patternName(pattern, item, index, original, strip) {
  const ext = path.extname(original).replace(/[^\w.]/g, "");
  let stem = original.slice(0, original.length - path.extname(original).length);
  if (strip) stem = stem.replace(strip, "");
  const seq = item.seq != null && item.seq !== "" ? String(item.seq) : String(index + 1);
  const values = { title: cleanPart(item.title != null ? item.title : stem), name: cleanPart(stem), ext };
  let out = String(pattern).replace(/\{(seq|title|name|ext)(?::0?(\d+)d?)?\}/g, (m, k, w) => (k === "seq" ? seq.padStart(Math.min(Number(w) || 0, 12), "0") : values[k]));
  if (ext && !out.toLowerCase().endsWith(ext.toLowerCase())) out += ext;
  return safeName(out);
}

// 整理清單：只收 http／https、檔名清乾淨、同一批裡重名加 (1)(2)
function planItems(items, { namePattern, strip } = {}) {
  const taken = new Set();
  return items.map((raw, index) => {
    const item = typeof raw === "string" ? { url: raw } : raw || {};
    let u;
    try { u = new URL(String(item.url || "")); } catch (_) { return { url: String(item.url || ""), error: "網址格式不對" }; }
    if (!/^https?:$/.test(u.protocol)) return { url: u.href, error: "只支援 http／https" };
    const original = nameFromUrl(u) || "download";
    let name = safeName(item.name) || (namePattern ? patternName(namePattern, item, index, original, strip) : original) || "download";
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    for (let i = 1; taken.has(name.toLowerCase()); i++) name = `${base} (${i})${ext}`;
    taken.add(name.toLowerCase());
    return { url: u.href, name };
  });
}

function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// 連線中斷、逾時、下載不完整、5xx／429 才重試；404 之類重抓也一樣
async function downloadOne(fetchImpl, item, dir, overwrite, idleMs) {
  let r;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    r = await downloadOnce(fetchImpl, item, dir, overwrite, idleMs);
    if (r.ok || !r.retryable) break;
  }
  delete r.retryable;
  return r;
}

async function downloadOnce(fetchImpl, item, dir, overwrite, idleMs) {
  const file = path.join(dir, item.name);
  if (!overwrite) {
    const st = await fs.promises.stat(file).catch(() => null);
    if (st && st.size > 0) return { ok: true, name: item.name, bytes: st.size, skipped: "已經存在" };
  }
  const part = file + ".part";
  const ctl = new AbortController();
  let timer = null;
  const bump = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), idleMs); };
  let handle = null;
  try {
    bump();
    const res = await fetchImpl(item.url, { redirect: "follow", signal: ctl.signal });
    if (!res.ok) return { ok: false, name: item.name, url: item.url, error: "HTTP " + res.status, retryable: res.status >= 500 || res.status === 429 };
    const type = String(res.headers.get("content-type") || "");
    // 要的是檔案卻拿到網頁（登入頁、錯誤頁）：不能當成下載成功
    if (/text\/html/i.test(type) && !/\.(html?|php|aspx?)$/i.test(item.name)) return { ok: false, name: item.name, url: item.url, error: "伺服器回的是網頁（可能要登入或連結失效），沒有存檔" };
    handle = await fs.promises.open(part, "w");
    let bytes = 0;
    for await (const chunk of res.body) { bump(); await handle.write(chunk); bytes += chunk.length; }
    await handle.close(); handle = null;
    const want = Number(res.headers.get("content-length"));
    if (!res.headers.get("content-encoding") && want > 0 && bytes !== want) throw new Error(`下載不完整（${bytes}/${want} bytes）`);
    await fs.promises.rename(part, file);
    return { ok: true, name: item.name, bytes };
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.rm(part, { force: true }).catch(() => {});
    return { ok: false, name: item.name, url: item.url, retryable: true, error: ctl.signal.aborted ? "太久沒有回應" : String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function downloadUrls({ items, dir, overwrite, name_pattern: namePattern, strip_regex: stripRegex, dry_run: dryRun } = {}, { fetchImpl, allowedRoots = [], confirm, idleMs = IDLE_TIMEOUT_MS } = {}) {
  if (!Array.isArray(items) || !items.length) return { ok: false, error: "urls 是空的" };
  if (items.length > MAX_ITEMS) return { ok: false, error: `一次最多 ${MAX_ITEMS} 個網址，請分批` };
  if (!dir || !path.isAbsolute(String(dir))) return { ok: false, error: "dir 要是資料夾的絕對路徑" };
  const target = path.resolve(String(dir));
  let strip = null;
  if (stripRegex) { try { strip = new RegExp(stripRegex, "g"); } catch (err) { return { ok: false, error: "strip_regex 不是合法的正規式：" + err.message }; } }
  const plan = planItems(items, { namePattern, strip });
  // 只看檔名（不下載、不寫檔）：讓模型先核對命名符不符合使用者的要求
  if (dryRun) return { ok: true, dry_run: true, dir: target, total: plan.length, files: plan.map((p) => (p.error ? { url: p.url, error: p.error } : { url: p.url, name: p.name })) };
  if (!allowedRoots.some((r) => isInside(r, target))) {
    const hosts = Array.from(new Set(plan.filter((p) => !p.error).map((p) => new URL(p.url).host))).join("、");
    const ok = confirm ? await confirm({ dir: target, count: plan.length, hosts }) : false;
    if (!ok) return { ok: false, error: "使用者沒有同意下載到這個資料夾（不在已授權的資料夾底下）：" + target };
  }
  await fs.promises.mkdir(target, { recursive: true });
  const results = new Array(plan.length);
  let next = 0;
  const worker = async () => {
    while (next < plan.length) {
      const i = next++; const p = plan[i];
      results[i] = p.error ? { ok: false, url: p.url, error: p.error } : await downloadOne(fetchImpl || fetch, p, target, !!overwrite, idleMs);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, plan.length) }, worker));
  const failed = results.filter((r) => !r.ok);
  const skipped = results.filter((r) => r.ok && r.skipped).length;
  return {
    ok: failed.length === 0, dir: target, total: plan.length,
    downloaded: results.length - failed.length - skipped, skipped, failed_count: failed.length,
    files: results.filter((r) => r.ok).map((r) => ({ name: r.name, bytes: r.bytes, skipped: r.skipped })),
    failed,
    ...(failed.length ? { error: `${failed.length} 個檔案沒有下載成功（見 failed）` } : {}),
  };
}

module.exports = { downloadUrls, planItems, safeName, cleanPart, isInside };
