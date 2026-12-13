// docview_zip_node.js — node 測試用的 zip 讀取器（只讀，用 zlib；瀏覽器用的是 JSZip）。
// 介面與讀取器一致：{ text(path), b64(path) }，找不到檔案回傳 null。
'use strict';
const fs = require('fs');
const zlib = require('zlib');

function openZipBuffer(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 65557; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到結尾目錄）');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = {};
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 中央目錄損壞');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const loff = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    entries[name] = { method, csize, loff };
    p += 46 + nlen + elen + clen;
  }
  function data(name) {
    const e = entries[name];
    if (!e) return null;
    const nlen = buf.readUInt16LE(e.loff + 26), elen = buf.readUInt16LE(e.loff + 28);
    const start = e.loff + 30 + nlen + elen;
    const raw = buf.subarray(start, start + e.csize);
    return e.method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
  }
  return {
    names: Object.keys(entries),
    text: async (name) => { const d = data(name); return d ? d.toString('utf8') : null; },
    b64: async (name) => { const d = data(name); return d ? d.toString('base64') : null; },
  };
}

function openZipFile(path) { return openZipBuffer(fs.readFileSync(path)); }

module.exports = { openZipBuffer, openZipFile };
