// node scripts/docgen-tests/docgen_host_cli.js < request.json > result.json
// 測試用的「宿主」：與 floating-assistant.js 的 _pyBridgeDocgen 同一套邏輯（pdf 用 NotoSansTC 註冊名、pptx／pdf 注入函式庫），
// 讀 stdin 的 {kind, model, fonts, lang}，寫 stdout 的 {b64}。函式庫位置：環境變數 FA_DOCGEN_LIBS（預設 E:/Temp/skills-docgen/libs）。
const fs = require('fs');
const path = require('path');
const O = require('../../renderer/src/docgen/docgen_office.js');

const LIBS = process.env.FA_DOCGEN_LIBS || 'E:/Temp/skills-docgen/libs';
// pptxgenjs 需要 jszip（宿主頁面裡是 window.JSZip）；測試環境從 nm/node_modules 解析
const NM = process.env.FA_DOCGEN_NODE_MODULES || 'E:/Temp/skills-docgen/nm/node_modules';
process.env.NODE_PATH = [process.env.NODE_PATH, NM].filter(Boolean).join(path.delimiter);
require('module').Module._initPaths();
const FONT_FILE = process.env.FA_DOCGEN_FONT || 'E:/Temp/skills-docgen/fonts/msjh.ttf';

function loadPdfmake() {
  const pdfMake = require(path.join(LIBS, 'pdfmake/package/build/pdfmake.js'));
  const vfs = require(path.join(LIBS, 'pdfmake/package/build/vfs_fonts.js'));
  // 宿主會把 CJK 字型以 NotoSansTC 名稱註冊；測試環境用微軟正黑體檔案代替
  pdfMake.vfs = Object.assign({}, vfs.pdfMake ? vfs.pdfMake.vfs : vfs, { 'NotoSansTC-Regular.ttf': fs.readFileSync(FONT_FILE).toString('base64'), 'NotoSansTC-Bold.ttf': fs.readFileSync(FONT_FILE).toString('base64') });
  pdfMake.fonts = Object.assign({}, pdfMake.fonts, { NotoSansTC: { normal: 'NotoSansTC-Regular.ttf', bold: 'NotoSansTC-Bold.ttf', italics: 'NotoSansTC-Regular.ttf', bolditalics: 'NotoSansTC-Bold.ttf' } });
  return pdfMake;
}

async function main() {
  const req = JSON.parse(fs.readFileSync(0, 'utf8'));
  const kind = String(req.kind || '');
  const libs = {};
  if (kind === 'pptx') libs.PptxGenJS = require(path.join(LIBS, 'pptxgenjs/package/dist/pptxgen.cjs.js'));
  else if (kind === 'pdf') libs.pdfmake = loadPdfmake();
  const fonts = kind === 'pdf' ? { latin: 'NotoSansTC', eastAsia: 'NotoSansTC', mono: 'NotoSansTC' } : (req.fonts || {});
  const bytes = await O.render(kind, req.model || {}, { libs, fonts, lang: req.lang || 'zh-TW' });
  process.stdout.write(JSON.stringify({ b64: Buffer.from(bytes).toString('base64'), size: bytes.length }));
}

main().catch((e) => { process.stderr.write('docgen_host_cli: ' + (e && e.stack || e) + '\n'); process.exit(1); });
