// node scripts/docgen-tests/docgen_office_slides.test.js -- 投影片版面：字級自動縮（20→12）、依文字量續頁（「（續 i/n）」）、影格比例與逐字稿欄、pdf 頁寬＝pptx 寬
const zlib = require('zlib');
const O = require('../../renderer/src/docgen/docgen_office.js');
const R = require('../../renderer/src/docgen/docgen_render.js');
let ok = 0; const bad = [];
function check(name, cond, extra) { if (cond) ok++; else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); }

function makePng(w, h) {
  const raw = Buffer.alloc(h * (w * 3 + 1));
  const T = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; }
  const crc = (b) => { let c = 0xFFFFFFFF; for (const x of b) c = T[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const ch = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', ih), ch('IDAT', zlib.deflateSync(raw)), ch('IEND', Buffer.alloc(0))]);
}
const landscape = makePng(16, 9), portrait = makePng(9, 16);
const longText = '這是一段很長的逐字稿，用來測試字級會不會自動縮小到能放進文字框。'.repeat(12);
const hugeText = Array.from({ length: 14 }, (_, i) => '第' + (i + 1) + '段：' + '內容很多很多的逐字稿文字，需要自動續頁才放得下。'.repeat(10)).join('\n');

// ---- 字級：短文字用 20；長文字縮小但不低於 12
const shortPages = O.layoutSlides({ slides: [{ title: '短', transcript: '一行字', image: { data: landscape } }] });
check('font: short text stays at 20', shortPages[0].size === 20, shortPages[0].size);
const longPages = O.layoutSlides({ slides: [{ title: '長', transcript: longText, image: { data: landscape } }] });
check('font: long text shrinks below 20', longPages[0].size < 20 && longPages[0].size >= 12, longPages.map((p) => p.size));
check('font: fitSize never below 12 when text fits', O.fitSize([{ text: longText, bullet: false }], 300, 400) >= 12 || O.fitSize([{ text: longText, bullet: false }], 300, 400) === 0);

// ---- 續頁：超量文字分成多頁，標題加「（續 i/n）」，文字不遺失
const multi = O.layoutSlides({ slides: [{ title: '長篇', transcript: hugeText, image: { data: landscape } }] });
check('paginate: overflow makes several pages', multi.length >= 2, multi.length);
check('paginate: titles carry （續 i/n）', multi.every((p, i) => p.title === '長篇（續 ' + (i + 1) + '/' + multi.length + '）'), multi.map((p) => p.title));
const joined = multi.map((p) => p.items.map((it) => it.text).join('')).join('');
check('paginate: no text lost', joined.replace(/\s/g, '') === hugeText.replace(/\s/g, ''), [joined.length, hugeText.length]);
check('paginate: every page font >= 12', multi.every((p) => p.size >= 12 && p.size <= 20));
check('paginate: image repeats on continuation pages', multi.every((p) => p.image && p.image.dataUrl));
const single = O.layoutSlides({ slides: [{ title: '一頁' }] });
check('paginate: no suffix when one page', single.length === 1 && single[0].title === '一頁');

// ---- 影格比例：直式影格的文字欄比橫式寬（依影格比例調整）
const land = O.layoutSlides({ slides: [{ title: 'L', transcript: '文字', image: { data: landscape } }] })[0];
const port = O.layoutSlides({ slides: [{ title: 'P', transcript: '文字', image: { data: portrait } }] })[0];
check('aspect: portrait frame leaves wider text column', port.text.w > land.text.w, [port.text.w, land.text.w]);
check('aspect: frame keeps its ratio', Math.abs(land.image.w / land.image.h - 16 / 9) < 1e-6 && Math.abs(port.image.w / port.image.h - 9 / 16) < 1e-6);
check('aspect: frame inside content area', land.image.x >= 0.6 - 1e-9 && land.image.x + land.image.w <= 12.733 && port.image.y >= 1.6 - 1e-9 && port.image.y + port.image.h <= 7.0 + 1e-9);

// ---- 逐字稿欄：pptx 與 pdf 都有，且是段落（不是條列）
const sl = { title: '逐字', lines: ['重點'], transcript: '第一段逐字稿\n第二段逐字稿', image: { data: landscape } };
const calls = [];
function FakePres() {}
FakePres.prototype.addSlide = function () { const s = { texts: [], images: [] }; calls.push(s); return { addText: (t, o) => s.texts.push({ t, o }), addImage: (o) => s.images.push(o), addTable() {}, addNotes() {} }; };
FakePres.prototype.write = () => Promise.resolve(new Uint8Array([0x50, 0x4b]));
let pdfDef = null;
O.render('pptx', { slides: [sl] }, { libs: { PptxGenJS: FakePres } }).then(() => {
  const items = calls[0].texts[1].t;
  check('transcript: pptx has both transcript paragraphs', items.some((x) => x.text === '第一段逐字稿') && items.some((x) => x.text === '第二段逐字稿'), items);
  check('transcript: paragraphs are not bullets', items.filter((x) => x.text.indexOf('逐字稿') >= 0).every((x) => !x.options.bullet));
  return O.render('pdf', { slides: [sl] }, { libs: { pdfmake: { createPdf: (d) => { pdfDef = d; return { getBuffer: (cb) => cb(new Uint8Array([0x25]).buffer) }; } } } });
}).then(() => {
  const stack = pdfDef.content.find((c) => c.stack);
  check('transcript: pdf stack has transcript text', JSON.stringify(stack).indexOf('第一段逐字稿') >= 0 && JSON.stringify(stack).indexOf('第二段逐字稿') >= 0);
  check('pdf page width equals 13.333 in (959.976 pt)', Math.abs(pdfDef.pageSize.width - 13.333 * 72) < 1e-9, pdfDef.pageSize.width);
  check('pdf page height equals 7.5 in', Math.abs(pdfDef.pageSize.height - 540) < 1e-9);
  console.log('docgen_office_slides: ' + ok + ' passed, ' + bad.length + ' failed');
  if (bad.length) { console.log(bad.join('\n')); process.exit(1); }
}).catch((e) => { console.error('docgen_office_slides: unexpected', e); process.exit(1); });
