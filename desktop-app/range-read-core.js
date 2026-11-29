"use strict";
// 範圍讀取（P2）：只讀，路徑必須落在使用者選的資料來源（fap 根，fap-roots.json 的 rootPath）之內。
// 主行程 main-ext.js 的 fa:rawfs:readRange 用這裡的函式；這裡不做 IPC、不碰 preload。
//   · 路徑必須是絕對路徑，不可含 NUL，不可含 .. 段。
//   · 先 realpath（跟著符號連結走），再檢查是否在某個來源根之下（根也 realpath）。Windows 不分大小寫。
//   · 同名前綴不算在內（來源 C:\data 不包含 C:\data2\x）。
//   · 單次讀取上限 MAX_BYTES（8 MB），offset 與 length 必須是非負整數。
const fs = require("fs");
const path = require("path");

const MAX_BYTES = 8 * 1024 * 1024;
const WIN = process.platform === "win32";

function norm(p) { return WIN ? p.toLowerCase() : p; }

// 回傳已解析（realpath）的目標路徑；不在任何來源根之下就丟錯。
async function resolveInRoots(p, roots, fsx) {
  const f = fsx || fs.promises;
  const s = p == null ? "" : String(p);
  if (!s.trim()) throw new Error("範圍讀取：路徑是空的");
  if (s.indexOf("\0") >= 0) throw new Error("範圍讀取：路徑含 NUL 字元");
  if (!path.isAbsolute(s)) throw new Error("範圍讀取：只接受絕對路徑");
  if (s.split(/[\\/]+/).some((seg) => seg === "..")) throw new Error("範圍讀取：路徑不可含 .. 段");
  let target;
  try { target = await f.realpath(path.resolve(s)); }
  catch (_) { throw new Error("範圍讀取：路徑不存在或無法存取"); }
  for (const r of roots || []) {
    let root;
    try { root = await f.realpath(path.resolve(String(r))); } catch (_) { continue; }
    const t = norm(target), rt = norm(root);
    if (t === rt || t.startsWith(rt + path.sep)) return target;
  }
  throw new Error("範圍讀取：路徑不在使用者選的資料來源內");
}

// 讀 [offset, offset+length) 的位元組。回傳 { path, offset, bytesRead, eof, base64 }。
async function readRangeFile(target, offset, length, opts) {
  const max = (opts && opts.maxBytes) || MAX_BYTES;
  const off = Number(offset), len = Number(length);
  if (!Number.isInteger(off) || off < 0) throw new Error("範圍讀取：offset 必須是非負整數");
  if (!Number.isInteger(len) || len < 0) throw new Error("範圍讀取：length 必須是非負整數");
  if (len > max) throw new Error("範圍讀取：單次上限 " + max + " 位元組（要求 " + len + "）");
  const fh = await fs.promises.open(target, "r");
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = len ? await fh.read(buf, 0, len, off) : { bytesRead: 0 };
    return { path: target, offset: off, bytesRead, eof: bytesRead < len, base64: buf.subarray(0, bytesRead).toString("base64") };
  } finally {
    await fh.close();
  }
}

// 主行程用：讀來源根清單（fap-roots.json 的內容，陣列或 null）→ 字串陣列
function rootPathsFrom(list) {
  return (Array.isArray(list) ? list : []).map((r) => (r && typeof r.rootPath === "string" ? r.rootPath : "")).filter(Boolean);
}

module.exports = { MAX_BYTES, resolveInRoots, readRangeFile, rootPathsFrom };
