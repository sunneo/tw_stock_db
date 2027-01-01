// 執行期才下載的大檔包（完整編輯器的程式、Java 類別庫、.NET、C/C++ 標頭）：一包是 gzip（4 位元組索引長度＋索引 JSON＋檔案內容接在一起），
// 切成每片 ≤20 MB；這裡負責打包、下載、合併、核對、解開。包的 sha256 釘在 docs-packs-list.js，對不上就不用。純 node，測試 scripts/docs-packs.test.js。
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto"), zlib = require("zlib");
const PART = 20 * 1024 * 1024;
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const okPath = (p) => typeof p === "string" && !!p && !/^[/\\]|^[A-Za-z]:|[\0\\]/.test(p) && !p.split("/").some((x) => x === ".." || x === "." || !x);

// files: [{ path（解開後的相對路徑，用 /）, data: Buffer }]
function pack(files) {
  const index = [], body = []; let at = 0;
  for (const f of files.slice().sort((a, b) => (a.path < b.path ? -1 : 1))) { if (!okPath(f.path)) throw new Error("路徑不合法：" + f.path); index.push([f.path, at, f.data.length]); body.push(f.data); at += f.data.length; }
  const head = Buffer.from(JSON.stringify(index)), n = Buffer.alloc(4); n.writeUInt32BE(head.length);
  return zlib.gzipSync(Buffer.concat([n, head].concat(body)), { level: 9 });
}
function unpack(gz) {
  const raw = zlib.gunzipSync(gz), n = raw.readUInt32BE(0), index = JSON.parse(raw.slice(4, 4 + n).toString("utf8")), from = 4 + n;
  return index.map(([p, at, size]) => { if (!okPath(p) || from + at + size > raw.length) throw new Error("包的內容不對：" + p); return { path: p, data: raw.slice(from + at, from + at + size) }; });
}
// 切片與清單：清單列出順序、大小、sha256；info 是給人看的欄位（來源、授權）
function split(name, version, gz, info) {
  const parts = []; for (let i = 0; i * PART < gz.length; i++) { const data = gz.slice(i * PART, (i + 1) * PART); parts.push({ file: name + ".pack." + String(i).padStart(3, "0"), size: data.length, sha256: sha(data), data }); }
  return { manifest: Object.assign({ format: "fa-docs-pack", version: 1, name, packVersion: version, size: gz.length, sha256: sha(gz), parts: parts.map(({ file, size, sha256 }) => ({ file, size, sha256 })) }, info || {}), parts };
}
function merge(manifest, buffers, pinned) {
  if (!manifest || manifest.format !== "fa-docs-pack" || !Array.isArray(manifest.parts) || buffers.length !== manifest.parts.length) throw new Error("清單格式不對");
  manifest.parts.forEach((p, i) => { if (buffers[i].length !== p.size || sha(buffers[i]) !== p.sha256) throw new Error("切片核對失敗：" + p.file); });
  const gz = Buffer.concat(buffers); if (gz.length !== manifest.size || sha(gz) !== manifest.sha256 || (pinned && pinned !== manifest.sha256)) throw new Error("合併後核對失敗：" + manifest.name); return gz;
}

const marker = (root, name) => path.join(root, ".packs", name + ".json");
const installed = (root, want) => { try { return JSON.parse(fs.readFileSync(marker(root, want.name), "utf8")).sha256 === want.sha256; } catch (_) { return false; } };
// 先全部核對才寫檔；標記最後寫，所以中途斷掉的不會被當成裝好
async function install(root, want, opts) {
  const o = opts || {}, get = o.get || (async (url) => { const r = await fetch(url, { signal: o.signal }); if (!r.ok) throw new Error("HTTP " + r.status + " " + url); return Buffer.from(await r.arrayBuffer()); });
  const say = o.progress || (() => {}), base = want.url.replace(/\/?$/, "/"), manifest = JSON.parse((await get(base + "manifest.json")).toString("utf8")), got = []; let done = 0;
  for (const p of manifest.parts || []) { if (!/^[\w.-]+$/.test(p.file)) throw new Error("清單格式不對"); say({ name: want.name, label: want.label, done, total: manifest.size }); got.push(await get(base + p.file)); done += p.size; }
  const files = unpack(merge(manifest, got, want.sha256)); say({ name: want.name, label: want.label, done, total: manifest.size });
  for (const f of files) { const to = path.join(root, ...f.path.split("/")); await fs.promises.mkdir(path.dirname(to), { recursive: true }); await fs.promises.writeFile(to, f.data); }
  await fs.promises.mkdir(path.join(root, ".packs"), { recursive: true }); await fs.promises.writeFile(marker(root, want.name), JSON.stringify({ sha256: want.sha256, files: files.length }));
  return { files: files.length };
}
module.exports = { PART, sha, pack, unpack, split, merge, installed, install };
