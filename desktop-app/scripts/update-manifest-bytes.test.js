// 熱更新清單的檢查碼要等於使用者端實際算出來的：二進位檔一個位元組都不能動，文字檔只允許 CRLF→LF。
// 以前 wasm 被當 utf8 文字轉過，清單跟檔案永遠對不上：更新後一直顯示「有更新」，沒有這兩個檔的舊安裝還會收到壞檔。用法：node scripts/update-manifest-bytes.test.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), md5 = (b) => crypto.createHash('md5').update(b).digest('hex'); let n = 0, bad = [];
const lf = (b) => (b.includes(0) ? b : Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
const m = JSON.parse(fs.readFileSync(path.join(root, 'renderer/update-manifest.json'), 'utf8'));
for (const [rel, h] of Object.entries(m.files)) { const b = lf(fs.readFileSync(path.join(root, rel))); n++; if (md5(b) !== h) bad.push('清單不符：' + rel); if (m.sizes[rel] !== b.length) bad.push('大小不符：' + rel); }
// 組出來的 patch：每個檔案（含分段接回來的）都跟來源一樣
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fa-patch-bytes-'));
try {
  execFileSync(process.execPath, [path.join(__dirname, 'make-live-patch.js'), out, '999999', 't'], { cwd: root, stdio: 'pipe', windowsHide: true, env: Object.assign({}, process.env, { LIVE_PATCH_PREV_REF: 'none/none' }) });
  const v2 = JSON.parse(fs.readFileSync(path.join(out, 'manifest.v2.json'), 'utf8'));
  for (const [rel, e] of Object.entries(v2.files)) { const src = lf(fs.readFileSync(path.join(root, rel))), got = e.parts && e.parts.length ? Buffer.concat(e.parts.map((p) => fs.readFileSync(path.join(out, p.path)))) : fs.readFileSync(path.join(out, e.path || rel)); n++; if (!got.equals(src) || md5(got) !== e.md5) bad.push('patch 內容不符：' + rel); }
} catch (e) { bad.push('組 patch 失敗：' + (/Error: (.*)/.exec(String(e.stderr || e.message)) || [0, e.message])[1]); } finally { fs.rmSync(out, { recursive: true, force: true }); }
const wasm = Object.keys(m.files).filter((f) => f.endsWith('.wasm')); n++; if (!wasm.length || wasm.some((f) => !WebAssembly.validate(fs.readFileSync(path.join(root, f))))) bad.push('wasm 檔不是有效的模組');
console.log(bad.length ? 'FAIL\n' + bad.join('\n') : 'PASS ' + n); process.exit(bad.length ? 1 : 0);
