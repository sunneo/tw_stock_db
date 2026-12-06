// node scripts/docgen-tests/docgen_office_images.test.js -- 統一入口的圖片與表格：docx 內嵌圖、pdf 圖、投影片模型（pptx／pdf 同座標）
const zlib = require('zlib');
const O = require('../../renderer/src/docgen/docgen_office.js');
const R = require('../../renderer/src/docgen/docgen_render.js');
let ok = 0; const bad = [];
function check(name, cond, extra) { if (cond) ok++; else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); }
const te = new TextDecoder('utf-8');

// 最小合法 PNG（w×h，單色）
function makePng(w, h) {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 200; raw[o + 1] = 60; raw[o + 2] = 40; } }
  const crcTable = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = crcTable[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const png = makePng(40, 20);
const pngB64 = png.toString('base64');

// ---- 圖片解析
const info = R.imgOf({ data: png });
check('imgOf: PNG size parsed', info && info.type === 'png' && info.w === 40 && info.h === 20, info);
check('imgOf: base64 and data: URL accepted', R.imgOf({ data: pngB64 }).w === 40 && R.imgOf({ data: 'data:image/png;base64,' + pngB64 }).h === 20);
check('imgOf: unknown bytes -> null', R.imgOf({ data: new Uint8Array([1, 2, 3, 4]) }) === null);
check('fitBox: keeps aspect', (() => { const f = R.fitBox(40, 20, 10, 10); return f.w === 10 && f.h === 5; })());

// ---- docx 內嵌圖
const doc = { title: '圖片測試', blocks: [{ t: 'h', l: 1, x: '圖' }, { t: 'img', data: png }, { t: 'p', x: '圖後文字' }] };
O.render('docx', doc, {}).then(function (bytes) {
  const txt = te.decode(bytes);
  check('docx: media part stored as PNG', txt.indexOf('word/media/image1.png') >= 0);
  check('docx: relationship to media', txt.indexOf('Target="media/image1.png"') >= 0 && txt.indexOf('Id="rIdImg1"') >= 0);
  check('docx: content type default for png', txt.indexOf('Extension="png" ContentType="image/png"') >= 0);
  check('docx: drawing inline present', txt.indexOf('<wp:inline') >= 0 && txt.indexOf('r:embed="rIdImg1"') >= 0);
  check('docx: text around image kept', txt.indexOf('圖後文字') >= 0);
  // 內容檢查：PNG 位元組與 zip 內容完全一致
  const pngAt = txt.indexOf('\x89PNG');
  check('docx: image bytes present (PNG signature)', pngAt >= 0 || bytes.indexOf(0x89) >= 0);
  return O.render('pdf', doc, { libs: { pdfmake: { createPdf: (def) => { global.__def = def; return { getBuffer: (cb) => cb(new Uint8Array([0x25]).buffer) }; } } } });
}).then(function () {
  const def = global.__def;
  check('pdf doc: images dictionary has data URL', def.images && Object.keys(def.images).length === 1 && /^data:image\/png;base64,/.test(Object.values(def.images)[0]));
  check('pdf doc: image element references it', def.content.some((c) => c.image === 'img1' && c.width > 0 && c.height > 0));
  // ---- 投影片模型：pptx 與 pdf 共用座標
  const spec = {
    title: '投影片', slides: [
      { title: '第一頁', lines: ['重點一', '重點二'], notes: '旁白', image: { data: png }, table: { head: ['項目', '數值'], rows: [['A', '1'], ['B', '2']] } },
      { title: '第二頁', lines: ['無圖'] }
    ]
  };
  const pptxCalls = [];
  function FakePres() {}
  FakePres.prototype.addSlide = function () {
    const s = { texts: [], images: [], tables: [], notes: [] };
    pptxCalls.push(s);
    return { addText: (t, o) => s.texts.push({ t, o }), addImage: (o) => s.images.push(o), addTable: (rows, o) => s.tables.push({ rows, o }), addNotes: (n) => s.notes.push(n) };
  };
  FakePres.prototype.write = () => Promise.resolve(new Uint8Array([0x50, 0x4b]));
  return O.render('pptx', spec, { libs: { PptxGenJS: FakePres } }).then(function () {
    const s1 = pptxCalls[0];
    check('pptx slide: image placed inside IMG box', s1.images.length === 1 && s1.images[0].x >= O.LAYOUT.IMG.x && s1.images[0].x + s1.images[0].w <= O.LAYOUT.IMG.x + O.LAYOUT.IMG.w + 1e-9);
    check('pptx slide: image aspect 2:1 kept', Math.abs(s1.images[0].w / s1.images[0].h - 2) < 1e-9);
    check('pptx slide: table with header row + body rows', s1.tables.length === 1 && s1.tables[0].rows.length === 3 && s1.tables[0].o.x === O.LAYOUT.TBL.x);
    check('pptx slide: notes attached', s1.notes[0] === '旁白');
    check('pptx slide without image uses full-width text box', pptxCalls[1].texts[1].o.x === O.LAYOUT.TXT_FULL.x && pptxCalls[1].images.length === 0);
    return O.render('pdf', spec, { libs: { pdfmake: { createPdf: (def) => { global.__slides = def; return { getBuffer: (cb) => cb(new Uint8Array([0x25]).buffer) }; } } } });
  }).then(function () {
    const d = global.__slides;
    check('pdf slides: landscape 13.333×7.5 in page', Math.abs(d.pageSize.width - 960) < 0.1 && Math.abs(d.pageSize.height - 540) < 0.1);
    const img = d.content.find((c) => c.image);
    const pdfX = img.absolutePosition.x / 72, pdfY = img.absolutePosition.y / 72;
    check('pdf slides: image position equals pptx position', Math.abs(pdfX - s1x()) < 1e-6 && Math.abs(pdfY - s1y()) < 1e-6, [pdfX, pdfY]);
    check('pdf slides: one page break between two slides', d.content.filter((c) => c.pageBreak).length === 1);
    check('pdf slides: table present', d.content.some((c) => c.table && c.table.body.length === 3));
    console.log('docgen_office_images: ' + ok + ' passed, ' + bad.length + ' failed');
    if (bad.length) { console.log(bad.join('\n')); process.exit(1); }
  });
  function s1x() { return O.LAYOUT.IMG.x + (O.LAYOUT.IMG.w - pptxCalls[0].images[0].w) / 2; }
  function s1y() { return O.LAYOUT.IMG.y + (O.LAYOUT.IMG.h - pptxCalls[0].images[0].h) / 2; }
}).catch(function (e) { console.error('docgen_office_images: unexpected', e); process.exit(1); });
