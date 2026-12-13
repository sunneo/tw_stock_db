// docview_core.test.js — 文件檢視器的測試（node）。執行：node renderer/src/docview/docview_core.test.js
// 1. 單元測試：XML 解析、實體、斷行與對齊、SVG 與文字座標 probe（假資料，不需要檔案）。
// 2. 樣本測試：若存在 E:/Temp/video-material/node-e2e/cvc.pptx、cvc.docx、cvc.pdf（教材重建的產出），
//    比對 pptx、docx、pdf 三者每一頁的文字行數、字級與座標。檔案不在就略過（印出 SKIP）。
'use strict';
const fs = require('fs');
const path = require('path');
const X = require('./docview_xml.js');
const C = require('./docview_core.js');
const P = require('./docview_pptx.js');
const D = require('./docview_docx.js');
const Z = require('./docview_zip_node.js');
const zlib = require('zlib');

let failed = 0, passed = 0;
function ok(cond, msg) { if (cond) passed++; else { failed++; console.log('FAIL: ' + msg); } }
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + '（實際 ' + JSON.stringify(a) + '，預期 ' + JSON.stringify(b) + '）'); }

// ── 1. XML ──
{
  const el = X.parse('<?xml version="1.0"?><!-- c --><a:p x="1&amp;2" y=\'q\'><a:t>A&lt;B&#20013;</a:t><a:br/></a:p>');
  eq(el.n, 'a:p', 'XML 根元素名稱');
  eq(el.a.x, '1&2', 'XML 屬性實體');
  eq(el.a.y, 'q', 'XML 單引號屬性');
  eq(X.textOf(X.kid(el, 't')), 'A<B中', 'XML 文字實體與數字實體');
  eq(X.kids(el, 'br').length, 1, 'XML 自閉合標籤');
  const cd = X.parse('<x><![CDATA[a<b]]></x>');
  eq(X.textOf(cd), 'a<b', 'CDATA');
}

// ── 2. 排版與座標 ──
{
  const box = { x: 10, y: 20, w: 200, h: 100 };
  const tb = { ins: { l: 0, t: 0, r: 0, b: 0 }, anchor: 't', wrap: true, paras: [{ align: 'l', runs: [{ text: 'hello world', size: 10, b: false, i: false, color: '#000000', font: 'Arial' }] }] };
  const lines = C.layoutTextBlock(box, tb);
  eq(lines.length, 1, '短字串一行');
  eq(lines[0].x, 10, '左對齊 x');
  eq(lines[0].y, 20, '第一行頂端 = 方塊頂端');
  eq(Math.round(lines[0].base * 100) / 100, 28, '基線 = 頂端 + 0.8 倍字級');
  // 斷行：窄方塊強制兩行
  const narrow = C.layoutTextBlock({ x: 0, y: 0, w: 30, h: 100 }, tb);
  ok(narrow.length >= 2, '窄方塊會斷行');
  // 置中（wrap none 也置中於方塊內）
  const centered = C.layoutTextBlock({ x: 0, y: 0, w: 200, h: 50 }, { ins: { l: 0, t: 0, r: 0, b: 0 }, anchor: 't', wrap: false, paras: [{ align: 'ctr', runs: [{ text: 'AB', size: 20, b: false, i: false, color: '#000000', font: 'Arial' }] }] });
  ok(centered[0].x > 50, '置中：x 大於左邊界');
  // 中文每字一個字級寬
  eq(Math.round(C.textWidth('中文', 10, false) * 100) / 100, 20, 'CJK 每字 1 em');
  // ASCII 用 Helvetica 字寬：A = 667/1000 em
  eq(Math.round(C.textWidth('A', 1000, false)), 667, 'ASCII 字寬取 AFM 表');
}

// ── 3. SVG 與 probe ──
{
  const page = { w: 300, h: 200, bg: '#ffffff', items: [
    { t: 'shape', geom: 'roundRect', x: 10, y: 10, w: 100, h: 40, fill: '#FF0000', stroke: null, sw: 0, adj: 0.2, tb: { ins: { l: 0, t: 0, r: 0, b: 0 }, anchor: 'ctr', wrap: true, paras: [{ align: 'ctr', runs: [{ text: '標題', size: 12, b: true, i: false, color: '#FFFFFF', font: 'Microsoft JhengHei' }] }] } },
    { t: 'img', x: 0, y: 100, w: 50, h: 50, href: 'data:image/png;base64,AAAA', crop: null },
  ] };
  const svg = C.pageSvg(page);
  ok(svg.indexOf('<svg') === 0 && svg.indexOf('</svg>') > 0, 'SVG 包含 svg 根元素');
  ok(svg.indexOf('<rect') >= 0 && svg.indexOf('rx=') >= 0, 'SVG 圓角矩形');
  ok(svg.indexOf('標題') >= 0, 'SVG 含文字');
  ok(svg.indexOf('<image') >= 0, 'SVG 含圖片');
  const texts = C.pageTexts(page);
  eq(texts.length, 1, 'probe 只回傳文字行');
  eq(texts[0].text, '標題', 'probe 文字內容');
  ok(texts[0].x > 10 && texts[0].x < 110, 'probe 座標落在方塊內');
  // 轉義：文字裡的 < 不會破壞 SVG
  const esc = C.pageSvg({ w: 10, h: 10, items: [{ t: 'shape', geom: 'rect', x: 0, y: 0, w: 10, h: 10, fill: null, tb: { ins: { l: 0, t: 0, r: 0, b: 0 }, anchor: 't', wrap: false, paras: [{ align: 'l', runs: [{ text: '<b>&', size: 8, b: false, i: false, color: '#000000', font: 'Arial' }] }] } }] });
  ok(esc.indexOf('&lt;b&gt;&amp;') >= 0, 'SVG 轉義');
}

// ── 4. 樣本：pptx／docx／pdf 三者逐頁比對（有檔案才跑） ──
const E2E = 'E:/Temp/video-material/node-e2e/';
const PPTX = E2E + 'cvc.pptx', DOCX = E2E + 'cvc.docx', PDF = E2E + 'cvc.pdf';

// 從 pdf 取出每頁文字的 (x, 基線, 字級)：只認 "1 0 0 1 x y Tm" 與 "/F n s Tf"，每個 Tj／TJ 記一筆
function pdfPositions(file) {
  const b = fs.readFileSync(file);
  const pages = [];
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(b.toString('latin1'))) !== null) {
    const s = m.index + m[0].length;
    const e = b.indexOf('endstream', s);
    if (e < 0) break;
    let d;
    try { d = zlib.inflateSync(b.subarray(s, e)); } catch (err) { continue; }
    const txt = d.toString('latin1');
    if (!/\bTf\b/.test(txt) || !/\bTj\b|\bTJ\b/.test(txt)) continue;
    const ops = [];
    let cur = null;
    for (const raw of txt.split('\n')) {
      const line = raw.trim();
      const tm = /^1 0 0 1 ([-\d.]+) ([-\d.]+) Tm$/.exec(line);
      if (tm) { cur = { x: +tm[1], yUp: +tm[2] }; continue; }
      const tf = /^\/F\d+ ([-\d.]+) Tf$/.exec(line);
      if (tf && cur) { cur.size = +tf[1]; continue; }
      if (/\bTj\b|\bTJ\b/.test(line) && cur) { ops.push(cur); cur = null; }
    }
    pages.push(ops);
  }
  return pages;
}

(async () => {
  if (!fs.existsSync(PPTX) || !fs.existsSync(DOCX) || !fs.existsSync(PDF)) {
    console.log('SKIP 樣本測試：找不到 ' + E2E + '（cvc.pptx／docx／pdf）');
  } else {
    const pp = await P.readPptx(Z.openZipFile(PPTX));
    const dd = await D.readDocx(Z.openZipFile(DOCX));
    const pdf = pdfPositions(PDF);
    eq(pp.pages.length, 11, 'pptx 頁數');
    eq(dd.pages.length, 11, 'docx 頁數');
    eq(pdf.length, 11, 'pdf 頁數');
    let lines = 0, xBad = 0, yBad = 0, sBad = 0, textBad = 0, cjkXBad = 0;
    for (let i = 0; i < 11; i++) {
      const a = C.pageTexts(pp.pages[i]), b = C.pageTexts(dd.pages[i]);
      eq(b.length, a.length, 'docx 與 pptx 第 ' + (i + 1) + ' 頁行數');
      eq(pdf[i].length, a.length, 'pdf 與 pptx 第 ' + (i + 1) + ' 頁行數');
      for (let k = 0; k < a.length; k++) {
        lines++;
        if (a[k].text !== b[k].text) textBad++;
        if (Math.abs(a[k].x - b[k].x) > 0.5 || Math.abs(a[k].base - b[k].base) > 0.5 || a[k].size !== b[k].size) { xBad++; }
        if (k < pdf[i].length) {
          const pyb = pp.pages[i].h - pdf[i][k].yUp;
          if (Math.abs(a[k].base - pyb) > 0.5) yBad++;
          if (Math.abs(a[k].size - pdf[i][k].size) > 0.01) sBad++;
          const cjk = /[\u2e80-\u9fff]/.test(a[k].text);
          if (cjk && Math.abs(a[k].x - pdf[i][k].x) > 0.5) cjkXBad++;
        }
      }
    }
    eq(textBad, 0, 'docx 與 pptx 文字內容逐行相同');
    eq(xBad, 0, 'docx 與 pptx 座標（x、基線、字級）逐行一致（0.5pt 內）');
    eq(yBad, 0, 'pdf 基線與檢視器一致（0.5pt 內）');
    eq(sBad, 0, 'pdf 字級與檢視器一致');
    eq(cjkXBad, 0, '含中文的行，x 與 pdf 一致（0.5pt 內）');
    console.log('樣本行數 ' + lines + '；拉丁字 x 與 pdf 有差異的行數不列入上面的斷言（見 REPORT.doc-viewer.md 第 6 節）');
  }
  console.log(failed ? '失敗 ' + failed + '，通過 ' + passed : '全部通過：' + passed + ' 項');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e.stack); process.exit(1); });
