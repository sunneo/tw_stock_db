// node scripts/docgen-tests/docgen_office.test.js -- 統一 Office／PDF 入口：內建 zip（STORE）、docx 直出（無外部程式）、pdf／pptx 注入路徑與錯誤訊息
const O = require('../../renderer/src/docgen/docgen_office.js');
let ok = 0; const bad = [];
function check(name, cond, extra) { if (cond) ok++; else bad.push(name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); }
const te = new TextDecoder('utf-8');
function u32(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; }
function u16(b, i) { return b[i] | (b[i + 1] << 8); }

// ---- CRC-32 標準測試向量
check('crc32: "123456789" = CBF43926', O.crc32(new TextEncoder().encode('123456789')) === 0xCBF43926, O.crc32(new TextEncoder().encode('123456789')));

// ---- zipStore：讀回 EOCD、每個項目的名稱與內容、CRC
const zipIn = [{ name: 'a.txt', data: 'hello' }, { name: '資料夾/中文.xml', data: '<x>繁體</x>' }];
const z = O.zipStore(zipIn);
const eocd = z.length - 22;
check('zip: EOCD signature', u32(z, eocd) === 0x06054b50, u32(z, eocd));
check('zip: entry count = 2', u16(z, eocd + 10) === 2);
let cd = u32(z, eocd + 16), names = [], crcOk = true;
for (let k = 0; k < 2; k++) {
  check('zip: central header sig #' + k, u32(z, cd) === 0x02014b50);
  const size = u32(z, cd + 20), crc = u32(z, cd + 16), nlen = u16(z, cd + 28), off = u32(z, cd + 42);
  const name = te.decode(z.subarray(cd + 46, cd + 46 + nlen));
  names.push(name);
  check('zip: local header sig #' + k, u32(z, off) === 0x04034b50);
  const dataStart = off + 30 + u16(z, off + 26);
  const data = z.subarray(dataStart, dataStart + size);
  if (O.crc32(data) !== crc) crcOk = false;
  if (k === 0) check('zip: content a.txt', te.decode(data) === 'hello');
  if (k === 1) check('zip: utf-8 content round-trips', te.decode(data) === '<x>繁體</x>', te.decode(data));
  cd += 46 + nlen;
}
check('zip: names round-trip (utf-8 flag)', names[0] === 'a.txt' && names[1] === '資料夾/中文.xml', names);
check('zip: stored CRC matches data', crcOk);

// ---- docx：內建直出，不需要任何外部程式或函式庫
const doc = {
  title: '測試報告', subtitle: '副標', meta: { version: '1.0', date: '2026-12-06', lang: 'zh-TW' },
  blocks: [
    { t: 'h', l: 1, x: '第一章' }, { t: 'p', x: '這是**粗體**的一段中文說明。' },
    { t: 'ul', items: ['項目一', '項目二'] }, { t: 'table', head: ['欄A', '欄B'], rows: [['甲', '乙']] },
    { t: 'code', lang: 'js', x: 'const a = 1;' }
  ]
};
O.render('docx', doc, {}).then(function (bytes) {
  check('docx: is zip (PK)', bytes[0] === 0x50 && bytes[1] === 0x4b);
  const txt = te.decode(bytes);
  check('docx: contains document.xml path', txt.indexOf('word/document.xml') >= 0);
  check('docx: default fonts are Microsoft JhengHei (latin + eastAsia)', txt.indexOf('w:ascii="Microsoft JhengHei"') >= 0 && txt.indexOf('w:eastAsia="Microsoft JhengHei"') >= 0);
  check('docx: lang zh-TW set', txt.indexOf('w:val="zh-TW"') >= 0);
  check('docx: body text present (stored, so readable)', txt.indexOf('這是') >= 0 && txt.indexOf('第一章') >= 0);
  return O.render('docx', doc, { fonts: { latin: 'Arial', eastAsia: 'Noto Sans TC', mono: 'Consolas' }, lang: 'en-US' });
}).then(function (bytes2) {
  const t2 = te.decode(bytes2);
  check('docx: fonts override applied to latin', t2.indexOf('w:ascii="Arial"') >= 0 && t2.indexOf('w:ascii="Calibri"') < 0);
  check('docx: fonts override applied to eastAsia', t2.indexOf('w:eastAsia="Noto Sans TC"') >= 0);
  check('docx: lang override applied', t2.indexOf('w:val="en-US"') >= 0);
  return O.render('pdf', doc, {});
}).then(function () { check('pdf without pdfmake must reject', false); }, function (e) {
  check('pdf without pdfmake: clear error, not a fallback', /pdfmake/.test(e.message), e.message);
  return O.render('pptx', { slides: [{ title: 'x' }] }, {});
}).then(function () { check('pptx without PptxGenJS must reject', false); }, function (e) {
  check('pptx without PptxGenJS: clear error', /PptxGenJS/.test(e.message), e.message);
  return O.render('xlsx', doc, {});
}).then(function () { check('unknown kind rejects', false); }, function (e) {
  check('unknown kind: clear error', /未知的輸出格式/.test(e.message), e.message);
  // 注入假的 pdfmake：確認字體與語言被傳進 docDefinition
  let seenDef = null;
  const fakePdfmake = { createPdf: function (def) { seenDef = def; return { getBuffer: function (cb) { cb(new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer); } }; } };
  return O.render('pdf', doc, { libs: { pdfmake: fakePdfmake }, fonts: { latin: 'Microsoft JhengHei' }, lang: 'zh-TW' }).then(function (out) {
    check('pdf: injected pdfmake receives docDefinition', seenDef && Array.isArray(seenDef.content), seenDef && Object.keys(seenDef));
    check('pdf: default font + language applied', seenDef.defaultStyle.font === 'Microsoft JhengHei' && seenDef.language === 'zh-TW');
    check('pdf: returns bytes from getBuffer', out[0] === 0x25 && out.length === 4);
  });
}).then(function () {
  // 注入假的 PptxGenJS：確認投影片、字體、備註都被呼叫
  const calls = { slides: 0, texts: [], notes: [] };
  function FakePres() { this.layout = ''; }
  FakePres.prototype.addSlide = function () {
    calls.slides++;
    return { addText: function (t, o) { calls.texts.push({ t: t, o: o }); }, addNotes: function (n) { calls.notes.push(n); } };
  };
  FakePres.prototype.write = function (o) { calls.outputType = o.outputType; return Promise.resolve(new Uint8Array([0x50, 0x4b, 3, 4])); };
  const spec = { title: '簡報', slides: [{ title: '第一頁', lines: ['重點一', '重點二'], notes: '講稿' }, { title: '第二頁', lines: [] }] };
  return O.render('pptx', spec, { libs: { PptxGenJS: FakePres }, fonts: { latin: 'Microsoft JhengHei', eastAsia: 'Microsoft JhengHei' } }).then(function (out) {
    check('pptx: one addSlide per slide', calls.slides === 2, calls.slides);
    check('pptx: title + bullets use eastAsia font', calls.texts[0].o.fontFace === 'Microsoft JhengHei' && calls.texts[1].o.fontFace === 'Microsoft JhengHei' && calls.texts[1].t.length === 2);
    check('pptx: notes attached', calls.notes.length === 1 && calls.notes[0] === '講稿');
    check('pptx: written as uint8array', calls.outputType === 'uint8array' && out[0] === 0x50);
  });
}).then(function () {
  console.log('docgen_office: ' + ok + ' passed, ' + bad.length + ' failed');
  if (bad.length) { console.log(bad.join('\n')); process.exit(1); }
}).catch(function (e) { console.error('docgen_office: unexpected', e); process.exit(1); });
