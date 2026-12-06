#!/usr/bin/env node
// video-report-verify-outputs.js — 內建後端輸出的單元層產出檢查（不需要真機）。
// 用法：node scripts/video-report-verify-outputs.js <資料夾> <base> [--keyframes N]
//   讀 <base>.pptx、<base>.pdf、<base>.docx，算出：pptx 投影片數、pdf 頁數、docx 內嵌圖片數與檔案格式是否正確。
//   --keyframes N：關鍵影格數（若有給，會一併列出，供報告寫「關鍵影格數」與「總頁數」兩個數字）。
//   規則（領導決定）：pdf 頁數 必須 等於 pptx 投影片數（兩者同一份投影片資料、續頁在兩邊同樣發生）。
//   不一致、缺檔、格式錯誤都會退出碼 1。
'use strict';
const fs = require('fs');
const path = require('path');

// 解析 zip 中央目錄的檔名（STORE 與 DEFLATE 都適用：檔名是明文）
function zipNames(buf) {
  const names = [];
  let i = buf.length - 22;
  while (i >= 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw new Error('不是有效的 zip（找不到 EOCD）');
  const count = buf.readUInt16LE(i + 10);
  let p = buf.readUInt32LE(i + 16);
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 中央目錄損壞');
    const n = buf.readUInt16LE(p + 28), x = buf.readUInt16LE(p + 30), c = buf.readUInt16LE(p + 32);
    names.push(buf.slice(p + 46, p + 46 + n).toString('utf8'));
    p += 46 + n + x + c;
  }
  return names;
}

function countPptxSlides(buf) {
  return zipNames(buf).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length;
}

function countDocxImages(buf) {
  return zipNames(buf).filter((n) => /^word\/media\//.test(n)).length;
}

function countPdfPages(buf) {
  if (buf.slice(0, 5).toString('latin1') !== '%PDF-') throw new Error('不是 PDF（檔頭不是 %PDF-）');
  const s = buf.toString('latin1');
  // 頁物件是 /Type /Page（不是 /Pages）；取「/Count」較可靠，取不到才數頁物件
  const m = s.match(/\/Type\s*\/Pages[\s\S]{0,400}?\/Count\s+(\d+)/);
  if (m) return parseInt(m[1], 10);
  return (s.match(/\/Type\s*\/Page(?!s)/g) || []).length;
}

function check(dir, base, keyframes) {
  const out = { ok: true, problems: [], keyframes: keyframes == null ? null : keyframes };
  const read = (ext) => {
    const f = path.join(dir, base + '.' + ext);
    if (!fs.existsSync(f)) { out.problems.push('缺檔：' + f); out.ok = false; return null; }
    const b = fs.readFileSync(f);
    if (!b.length) { out.problems.push('空檔：' + f); out.ok = false; return null; }
    return b;
  };
  const pptx = read('pptx'), pdf = read('pdf'), docx = read('docx');
  if (pptx) { try { out.pptxSlides = countPptxSlides(pptx); } catch (e) { out.problems.push('pptx：' + e.message); out.ok = false; } }
  if (pdf) { try { out.pdfPages = countPdfPages(pdf); } catch (e) { out.problems.push('pdf：' + e.message); out.ok = false; } }
  if (docx) { try { out.docxImages = countDocxImages(docx); } catch (e) { out.problems.push('docx：' + e.message); out.ok = false; } }
  if (out.pptxSlides != null && out.pdfPages != null && out.pptxSlides !== out.pdfPages) {
    out.problems.push('頁數不一致：pdf ' + out.pdfPages + ' 頁 ≠ pptx ' + out.pptxSlides + ' 張'); out.ok = false;
  }
  if (out.pptxSlides != null && out.pptxSlides === 0) { out.problems.push('pptx 沒有投影片'); out.ok = false; }
  if (out.docxImages != null && keyframes != null && out.docxImages !== keyframes) {
    out.problems.push('docx 影格數 ' + out.docxImages + ' ≠ 關鍵影格數 ' + keyframes); out.ok = false;
  }
  return out;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const kIdx = args.indexOf('--keyframes');
  const keyframes = kIdx >= 0 ? parseInt(args[kIdx + 1], 10) : null;
  const pos = args.filter((a, i) => a !== '--keyframes' && (kIdx < 0 || i !== kIdx + 1));
  if (pos.length < 2) { console.error('用法：node scripts/video-report-verify-outputs.js <資料夾> <base> [--keyframes N]'); process.exit(2); }
  const r = check(pos[0], pos[1], keyframes);
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}

module.exports = { check, countPptxSlides, countPdfPages, countDocxImages, zipNames };
