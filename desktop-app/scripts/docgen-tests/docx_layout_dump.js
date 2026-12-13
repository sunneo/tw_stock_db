// docx_layout_dump.js — 由向量頁面的 spec（JSON）產生：docx 檔、每頁的版面操作（layout.json）。
// layout.json 給 pdf_position_check.py 用：把 docx 轉成 pdf 後，比對 pdf 裡文字的實際位置與版面約定。
// 用法：node scripts/docgen-tests/docx_layout_dump.js <spec.json> <輸出資料夾>
// 之後（在輸出資料夾裡）：soffice --headless --convert-to pdf out.docx
//   python -I scripts/docgen-tests/pdf_position_check.py <資料夾>/out.pdf <資料夾>/layout.json <字型.ttf> <粗體字型.ttf>
'use strict';
var fs = require('fs'), path = require('path');
var ROOT = path.join(__dirname, '../../renderer/src/docgen');
var Office = require(path.join(ROOT, 'docgen_office.js'));
var V = require(path.join(ROOT, 'docgen_vector.js'));
var A = process.argv.slice(2);
if (A.length < 2) { console.error('用法：node docx_layout_dump.js <spec.json> <輸出資料夾>'); process.exit(2); }
// 影像位元組在 JSON 裡是 {type:'Buffer',data:[...]}，要還原成 Buffer
var spec = JSON.parse(fs.readFileSync(A[0], 'utf8'), function (k, v) { return v && v.type === 'Buffer' && Array.isArray(v.data) ? Buffer.from(v.data) : v; });
var OUT = A[1];
fs.mkdirSync(OUT, { recursive: true });
var layout = spec.pages.map(function (p) { return V.layoutPage(p, V.A4); });
fs.writeFileSync(path.join(OUT, 'layout.json'), JSON.stringify(layout));
Office.render('docx', spec, { fonts: { latin: 'Microsoft JhengHei', eastAsia: 'Microsoft JhengHei', mono: 'Microsoft JhengHei' }, lang: 'zh-TW' })
  .then(function (b) { fs.writeFileSync(path.join(OUT, 'out.docx'), Buffer.from(b)); console.log('docx ' + b.length + ' 位元組，' + layout.length + ' 頁'); })
  .catch(function (e) { console.error('失敗：' + (e && e.stack || e)); process.exit(1); });
