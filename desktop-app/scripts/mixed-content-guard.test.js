// 混合內容守門：https 網頁不送 http:// 遠端模型請求（瀏覽器會擋，且錯誤是瀏覽器內部字樣）。
// 直接從 renderer/src/floating-assistant.js 取出 faIsMixedContentBlocked，用假的 window 環境測。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'src', 'floating-assistant.js'), 'utf8');
const a = src.indexOf('const FA_MIXED_CONTENT_MSG');
const b = src.indexOf('const FaLlm = {', a);
assert.ok(a >= 0 && b > a, 'mixed-content helpers not found in floating-assistant.js');
const api = new Function(src.slice(a, b) + '\nreturn { faIsMixedContentBlocked, faMixedContentError, FA_MIXED_CONTENT_MSG };')();
const { faIsMixedContentBlocked, faMixedContentError, FA_MIXED_CONTENT_MSG } = api;

const page = (href, extra) => Object.assign({ location: { protocol: new URL(href).protocol, href } }, extra || {});
const web = page('https://sunneo.github.io/tw_stock_db/web/');
const desk = page('https://sunneo.github.io/tw_stock_db/web/', { desktopAPI: {} });
const plainHttp = page('http://localhost:8080/');
let n = 0;
function t(name, fn) { fn(); n++; console.log('ok', name); }

t('https page + http remote model is blocked', () => {
  assert.strictEqual(faIsMixedContentBlocked('http://172.17.32.50:8084/chat/completions', web), true);
});
t('https page + http://localhost allowed (127.0.0.1, [::1], *.localhost too)', () => {
  assert.strictEqual(faIsMixedContentBlocked('http://localhost:8084/chat/completions', web), false);
  assert.strictEqual(faIsMixedContentBlocked('http://127.0.0.1:8084/v1/messages', web), false);
  assert.strictEqual(faIsMixedContentBlocked('http://[::1]:8084/chat/completions', web), false);
  assert.strictEqual(faIsMixedContentBlocked('http://llm.localhost:8084/chat/completions', web), false);
});
t('desktop (desktopAPI present) allowed even for http remote', () => {
  assert.strictEqual(faIsMixedContentBlocked('http://172.17.32.50:8084/chat/completions', desk), false);
});
t('https page + https remote allowed', () => {
  assert.strictEqual(faIsMixedContentBlocked('https://api.example.com/v1/chat/completions', web), false);
});
t('http page is not mixed content', () => {
  assert.strictEqual(faIsMixedContentBlocked('http://172.17.32.50:8084/chat/completions', plainHttp), false);
});
t('relative or empty url on https page is allowed', () => {
  assert.strictEqual(faIsMixedContentBlocked('/chat/completions', web), false);
  assert.strictEqual(faIsMixedContentBlocked('', web), false);
});
t('error carries the human line only', () => {
  const e = faMixedContentError();
  assert.strictEqual(e.message, FA_MIXED_CONTENT_MSG);
  assert.strictEqual(e.message, '這個模型是 http:// 位址，網頁版（https）會被瀏覽器擋下。請改用桌面版，或把伺服器改成 https。');
  assert.ok(!/coi-serviceworker|Failed to fetch|ERR_FAILED/.test(e.message));
});
t('benchmark checks the guard before any probe (blocked row never sends)', () => {
  const i = src.indexOf('async _benchmarkModelRow(rowId)');
  const j = src.indexOf('row.abilityTags = Object.assign({}, row.abilityTags, { testing: true });', i);
  const g = src.indexOf('faIsMixedContentBlocked(cfg.apiUrl)', i);
  assert.ok(i > 0 && g > i && g < j, 'guard must sit before the testing/probe code');
});
t('blocked row is rendered as 無法測試（混合內容）', () => {
  assert.ok(src.includes("row.abilityTags.mixedContent) ? '無法測試（混合內容）'"));
});
console.log(`mixed-content-guard: ${n}/${n} passed`);
